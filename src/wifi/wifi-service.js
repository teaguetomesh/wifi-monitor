const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);

const BAND_ORDER = ["2.4 GHz", "5 GHz", "6 GHz"];
const CHANNEL_PLANS = {
  "2.4 GHz": [1, 6, 11],
  "5 GHz": [
    36, 40, 44, 48,
    52, 56, 60, 64,
    100, 104, 108, 112,
    116, 120, 124, 128,
    132, 136, 140, 144,
    149, 153, 157, 161,
    165
  ],
  "6 GHz": [5, 21, 37, 53, 69, 85, 101, 117, 133, 149, 165, 181, 197, 213, 229]
};

async function getWifiSnapshot() {
  if (process.platform !== "linux") {
    return {
      ok: false,
      timestamp: new Date().toISOString(),
      error: "This build currently supports Linux systems that use NetworkManager and nmcli."
    };
  }

  try {
    const [deviceStatus, wifiList] = await Promise.all([
      runNmcli(["-m", "multiline", "-f", "DEVICE,TYPE,STATE,CONNECTION", "device", "status"]),
      runNmcli([
        "-m", "multiline",
        "-f", "IN-USE,SSID,BSSID,MODE,CHAN,FREQ,RATE,SIGNAL,BARS,SECURITY",
        "device", "wifi", "list",
        "--rescan", "auto"
      ])
    ]);

    const devices = parseDeviceRecords(deviceStatus);
    const networks = parseWifiRecords(wifiList);
    const adapter = selectWifiAdapter(devices);
    const currentConnection = networks.find((network) => network.active) || null;
    const bandSummary = BAND_ORDER.map((band) =>
      summarizeBand({
        band,
        currentConnection,
        networks: networks.filter((network) => network.band === band)
      })
    );
    const bestBand = chooseBestBand(bandSummary);
    const notes = buildNotes({ adapter, bandSummary, bestBand, currentConnection, networks });

    return {
      ok: true,
      timestamp: new Date().toISOString(),
      adapter,
      currentConnection,
      networks,
      bandSummary,
      bestBand,
      notes
    };
  } catch (error) {
    return {
      ok: false,
      timestamp: new Date().toISOString(),
      error: normalizeNmcliError(error)
    };
  }
}

async function runNmcli(args) {
  const { stdout } = await execFileAsync("nmcli", args, {
    timeout: 10000,
    maxBuffer: 1024 * 1024
  });

  return stdout.trim();
}

function parseDeviceRecords(output) {
  return parseMultilineRecords(output).map((record) => ({
    device: normalizeEmpty(record.DEVICE),
    type: normalizeEmpty(record.TYPE),
    state: normalizeEmpty(record.STATE),
    connection: denormalizePlaceholder(record.CONNECTION)
  }));
}

function parseWifiRecords(output) {
  return parseMultilineRecords(output)
    .map((record) => {
      const frequencyMHz = parseInteger(record.FREQ);
      const signal = parseInteger(record.SIGNAL);
      const channel = parseInteger(record.CHAN);
      const ssid = denormalizePlaceholder(record.SSID);

      return {
        active: normalizeEmpty(record["IN-USE"]) === "*",
        ssid,
        ssidLabel: ssid || "Hidden network",
        bssid: denormalizePlaceholder(record.BSSID),
        mode: denormalizePlaceholder(record.MODE),
        channel,
        frequencyMHz,
        band: bandFromFrequency(frequencyMHz),
        rateMbps: parseFloatValue(record.RATE),
        signal,
        bars: denormalizePlaceholder(record.BARS),
        security: normalizeSecurity(record.SECURITY)
      };
    })
    .filter((network) => network.bssid)
    .sort((left, right) => {
      const signalDelta = (right.signal || 0) - (left.signal || 0);
      if (signalDelta !== 0) {
        return signalDelta;
      }

      return left.ssidLabel.localeCompare(right.ssidLabel);
    });
}

function parseMultilineRecords(output) {
  const records = [];
  let currentRecord = {};

  const flushRecord = () => {
    if (Object.keys(currentRecord).length > 0) {
      records.push(currentRecord);
      currentRecord = {};
    }
  };

  for (const rawLine of output.split(/\r?\n/)) {
    if (!rawLine.trim()) {
      flushRecord();
      continue;
    }

    const delimiterIndex = rawLine.indexOf(":");
    if (delimiterIndex === -1) {
      continue;
    }

    const key = rawLine.slice(0, delimiterIndex).trim();
    const value = rawLine.slice(delimiterIndex + 1).trim();

    if (Object.prototype.hasOwnProperty.call(currentRecord, key)) {
      flushRecord();
    }

    currentRecord[key] = value;
  }

  flushRecord();
  return records;
}

function selectWifiAdapter(devices) {
  const wifiDevices = devices.filter((device) => device.type === "wifi");
  return wifiDevices.find((device) => device.state === "connected") || wifiDevices[0] || null;
}

function summarizeBand({ band, currentConnection, networks }) {
  const visibleChannels = [...new Set(networks.map((network) => network.channel).filter(Boolean))];
  const candidateChannels = [...new Set([...(CHANNEL_PLANS[band] || []), ...visibleChannels])].sort((a, b) => a - b);
  const exactChannelScores = buildExactChannelScores(networks);
  const bestChannels = candidateChannels
    .map((channel) => ({
      channel,
      score: roundScore(scoreChannel({ band, channel, networks })),
      networkCount: networks.filter((network) => channelOverlapWeight({ band, channel, networkChannel: network.channel }) > 0).length
    }))
    .sort((left, right) => {
      const scoreDelta = left.score - right.score;
      if (scoreDelta !== 0) {
        return scoreDelta;
      }

      const countDelta = left.networkCount - right.networkCount;
      if (countDelta !== 0) {
        return countDelta;
      }

      return left.channel - right.channel;
    })
    .slice(0, 4);

  const busiestChannel = [...exactChannelScores.values()]
    .sort((left, right) => {
      const weightDelta = right.weight - left.weight;
      if (weightDelta !== 0) {
        return weightDelta;
      }

      return left.channel - right.channel;
    })[0] || null;

  const congestionScore = roundScore(
    networks.reduce((total, network) => total + signalWeight(network.signal), 0)
  );

  return {
    band,
    networkCount: networks.length,
    uniqueNetworkCount: new Set(networks.map((network) => network.ssid || network.bssid)).size,
    congestionScore,
    strongestSignal: networks.length ? Math.max(...networks.map((network) => network.signal || 0)) : null,
    currentBand: currentConnection ? currentConnection.band === band : false,
    currentChannelScore:
      currentConnection && currentConnection.band === band
        ? roundScore(scoreChannel({ band, channel: currentConnection.channel, networks }))
        : null,
    busiestChannel: busiestChannel
      ? {
          channel: busiestChannel.channel,
          networkCount: busiestChannel.count,
          score: roundScore(busiestChannel.weight)
        }
      : null,
    bestChannels
  };
}

function buildExactChannelScores(networks) {
  const channelScores = new Map();

  for (const network of networks) {
    if (!network.channel) {
      continue;
    }

    const existing = channelScores.get(network.channel) || {
      channel: network.channel,
      count: 0,
      weight: 0
    };

    existing.count += 1;
    existing.weight += signalWeight(network.signal);
    channelScores.set(network.channel, existing);
  }

  return channelScores;
}

function scoreChannel({ band, channel, networks }) {
  return networks.reduce(
    (total, network) =>
      total + signalWeight(network.signal) * channelOverlapWeight({ band, channel, networkChannel: network.channel }),
    0
  );
}

function channelOverlapWeight({ band, channel, networkChannel }) {
  if (!channel || !networkChannel) {
    return 0;
  }

  const distance = Math.abs(channel - networkChannel);

  if (band === "2.4 GHz") {
    if (distance === 0) {
      return 1;
    }
    if (distance === 1) {
      return 0.72;
    }
    if (distance === 2) {
      return 0.45;
    }
    if (distance === 3) {
      return 0.2;
    }
    return 0;
  }

  if (band === "5 GHz") {
    if (distance === 0) {
      return 1;
    }
    if (distance === 4) {
      return 0.32;
    }
    if (distance === 8) {
      return 0.14;
    }
    return 0;
  }

  if (band === "6 GHz") {
    return distance === 0 ? 1 : 0;
  }

  return distance === 0 ? 1 : 0;
}

function chooseBestBand(bandSummary) {
  return [...bandSummary].sort((left, right) => {
    const scoreDelta = left.congestionScore - right.congestionScore;
    if (scoreDelta !== 0) {
      return scoreDelta;
    }

    const networkDelta = left.networkCount - right.networkCount;
    if (networkDelta !== 0) {
      return networkDelta;
    }

    return BAND_ORDER.indexOf(right.band) - BAND_ORDER.indexOf(left.band);
  })[0] || null;
}

function buildNotes({ adapter, bandSummary, bestBand, currentConnection }) {
  const notes = [];

  if (adapter) {
    notes.push(
      `Adapter ${adapter.device} is ${adapter.state}${adapter.connection ? ` on ${adapter.connection}` : ""}.`
    );
  } else {
    notes.push("No active Wi-Fi adapter was reported by NetworkManager.");
  }

  if (currentConnection) {
    notes.push(
      `Current link: ${currentConnection.ssidLabel} on ${currentConnection.band} channel ${currentConnection.channel || "?"} at ${currentConnection.signal || "?"}% signal.`
    );
  } else {
    notes.push("No active Wi-Fi connection was detected, but nearby access points are still listed below.");
  }

  if (currentConnection && bestBand) {
    if (bestBand.band !== currentConnection.band) {
      const supportHint = bestBand.band === "6 GHz" ? " if your router and client support it" : "";
      notes.push(`${bestBand.band} looks quieter than ${currentConnection.band} right now${supportHint}.`);
    } else {
      const currentBandSummary = bandSummary.find((band) => band.band === currentConnection.band);
      const bestChannel = currentBandSummary && currentBandSummary.bestChannels[0];
      if (bestChannel && bestChannel.channel !== currentConnection.channel) {
        notes.push(
          `Within ${currentConnection.band}, channel ${bestChannel.channel} looks lighter than your current channel ${currentConnection.channel}.`
        );
      } else {
        notes.push(`Your current band ${currentConnection.band} is already one of the calmer choices in this scan.`);
      }
    }
  }

  return notes.slice(0, 3);
}

function bandFromFrequency(frequencyMHz) {
  if (!frequencyMHz) {
    return "Unknown";
  }

  if (frequencyMHz < 3000) {
    return "2.4 GHz";
  }

  if (frequencyMHz < 5925) {
    return "5 GHz";
  }

  return "6 GHz";
}

function signalWeight(signal) {
  if (!signal) {
    return 0.4;
  }

  return Math.max(0.4, Math.pow(signal / 100, 1.5) * 5);
}

function parseInteger(value) {
  const match = normalizeEmpty(value).match(/-?\d+/);
  return match ? Number(match[0]) : null;
}

function parseFloatValue(value) {
  const match = normalizeEmpty(value).match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
}

function normalizeSecurity(value) {
  const normalized = denormalizePlaceholder(value);
  return normalized || "Open";
}

function normalizeEmpty(value) {
  return typeof value === "string" ? value.trim() : "";
}

function denormalizePlaceholder(value) {
  const normalized = normalizeEmpty(value);
  return normalized === "--" ? null : normalized;
}

function roundScore(value) {
  return Math.round(value * 10) / 10;
}

function normalizeNmcliError(error) {
  const stderr = typeof error.stderr === "string" ? error.stderr.trim() : "";

  if (error.code === "ENOENT") {
    return "nmcli is not installed or is not available on PATH.";
  }

  if (stderr.includes("Could not create NMClient object")) {
    return "NetworkManager could not be reached. Make sure the app can access nmcli and that NetworkManager is running.";
  }

  if (stderr) {
    return stderr;
  }

  return error.message || "Wi-Fi scan failed for an unknown reason.";
}

module.exports = {
  getWifiSnapshot
};
