const AUTO_REFRESH_MS = 15000;

const elements = {};
let refreshInFlight = false;
let refreshTimer = null;

document.addEventListener("DOMContentLoaded", () => {
  cacheElements();
  bindEvents();
  loadSnapshot({ showBusyMessage: true });
  refreshTimer = window.setInterval(() => {
    loadSnapshot({ silent: true });
  }, AUTO_REFRESH_MS);
});

window.addEventListener("beforeunload", () => {
  if (refreshTimer) {
    window.clearInterval(refreshTimer);
  }
});

function cacheElements() {
  elements.heroSummary = document.getElementById("heroSummary");
  elements.noteChips = document.getElementById("noteChips");
  elements.refreshButton = document.getElementById("refreshButton");
  elements.adapterBadge = document.getElementById("adapterBadge");
  elements.lastUpdated = document.getElementById("lastUpdated");
  elements.scanHealth = document.getElementById("scanHealth");
  elements.currentConnection = document.getElementById("currentConnection");
  elements.bandSummary = document.getElementById("bandSummary");
  elements.channelRecommendations = document.getElementById("channelRecommendations");
  elements.networkTableBody = document.getElementById("networkTableBody");
  elements.statusMessage = document.getElementById("statusMessage");
}

function bindEvents() {
  elements.refreshButton.addEventListener("click", () => {
    loadSnapshot({ manual: true, showBusyMessage: true });
  });
}

async function loadSnapshot({ manual = false, silent = false, showBusyMessage = false } = {}) {
  if (refreshInFlight) {
    return;
  }

  if (!window.wifiMonitor || typeof window.wifiMonitor.getSnapshot !== "function") {
    renderError("The Electron preload bridge is unavailable.");
    return;
  }

  refreshInFlight = true;
  setBusyState(true);
  if (showBusyMessage) {
    setStatus(manual ? "Refreshing nearby networks..." : "Scanning nearby networks...", "neutral");
  }

  try {
    const snapshot = await window.wifiMonitor.getSnapshot();
    if (!snapshot.ok) {
      renderError(snapshot.error || "The Wi-Fi scan failed.");
      return;
    }

    renderSnapshot(snapshot);
    if (!silent) {
      setStatus(`Watching ${snapshot.networks.length} visible access points.`, "neutral");
    }
  } catch (error) {
    renderError(error.message || "The Wi-Fi scan failed.");
  } finally {
    refreshInFlight = false;
    setBusyState(false);
  }
}

function renderSnapshot(snapshot) {
  const currentConnection = snapshot.currentConnection;
  const bestBand = snapshot.bestBand;

  elements.heroSummary.textContent = buildHeroSummary(snapshot);
  elements.noteChips.innerHTML = snapshot.notes.map((note) => chipMarkup(note)).join("");
  elements.adapterBadge.textContent = snapshot.adapter
    ? `${snapshot.adapter.device} · ${snapshot.adapter.state}`
    : "No adapter detected";
  elements.lastUpdated.textContent = new Intl.DateTimeFormat([], {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit"
  }).format(new Date(snapshot.timestamp));
  elements.scanHealth.textContent = bestBand
    ? `${bestBand.band} currently looks quietest`
    : "No recommendation available";

  renderCurrentConnection(currentConnection);
  renderBandSummary(snapshot.bandSummary, bestBand);
  renderRecommendations(snapshot.bandSummary, currentConnection);
  renderNetworks(snapshot.networks);
}

function renderCurrentConnection(connection) {
  if (!connection) {
    elements.currentConnection.innerHTML = `
      <article class="empty-state">
        <h3>No active Wi-Fi link</h3>
        <p>The scanner can still survey nearby access points while your adapter is idle.</p>
      </article>
    `;
    return;
  }

  const stats = [
    statCard("SSID", connection.ssidLabel),
    statCard("Band", connection.band),
    statCard("Channel", connection.channel || "Unknown"),
    statCard("Signal", `${connection.signal || 0}%`),
    statCard("Frequency", connection.frequencyMHz ? `${connection.frequencyMHz} MHz` : "Unknown"),
    statCard("Security", connection.security),
    statCard("Rate", connection.rateMbps ? `${connection.rateMbps} Mbit/s` : "Unknown"),
    statCard("BSSID", connection.bssid || "Unknown")
  ];

  elements.currentConnection.innerHTML = stats.join("");
}

function renderBandSummary(bands, bestBand) {
  elements.bandSummary.innerHTML = bands
    .map((band) => {
      const bestChannel = band.bestChannels[0];
      const tags = [
        bestBand && bestBand.band === band.band ? `<span class="flag flag-best">Best opening</span>` : "",
        band.currentBand ? `<span class="flag flag-current">Current band</span>` : ""
      ]
        .filter(Boolean)
        .join("");

      return `
        <article class="band-card ${bestBand && bestBand.band === band.band ? "band-card-best" : ""}">
          <div class="band-card-top">
            <div>
              <p class="band-title">${band.band}</p>
              <p class="band-subtitle">${band.networkCount} visible radios</p>
            </div>
            <div class="flag-group">${tags}</div>
          </div>
          <div class="band-card-body">
            <div class="band-metric">
              <span class="metric-value">${formatScore(band.congestionScore)}</span>
              <span class="metric-label">Congestion score</span>
            </div>
            <div class="band-mini-grid">
              <div>
                <span class="mini-label">Unique networks</span>
                <strong>${band.uniqueNetworkCount}</strong>
              </div>
              <div>
                <span class="mini-label">Best channel</span>
                <strong>${bestChannel ? bestChannel.channel : "n/a"}</strong>
              </div>
              <div>
                <span class="mini-label">Busiest channel</span>
                <strong>${band.busiestChannel ? band.busiestChannel.channel : "n/a"}</strong>
              </div>
            </div>
          </div>
        </article>
      `;
    })
    .join("");
}

function renderRecommendations(bands, currentConnection) {
  elements.channelRecommendations.innerHTML = bands
    .map((band) => {
      const currentChannel =
        currentConnection && currentConnection.band === band.band ? currentConnection.channel : null;

      return `
        <section class="channel-lane">
          <div class="channel-lane-header">
            <div>
              <p class="band-title">${band.band}</p>
              <p class="lane-copy">Lower scores suggest less crowding from nearby radios.</p>
            </div>
            ${
              currentChannel
                ? `<span class="flag flag-current">Current channel ${currentChannel}</span>`
                : `<span class="flag">Not connected here</span>`
            }
          </div>
          <div class="channel-pill-row">
            ${band.bestChannels
              .map(
                (option, index) => `
                  <article class="channel-pill ${index === 0 ? "channel-pill-top" : ""}">
                    <span class="pill-rank">${index === 0 ? "Pick" : `Alt ${index}`}</span>
                    <strong>Ch ${option.channel}</strong>
                    <span class="pill-score">score ${formatScore(option.score)}</span>
                    <span class="pill-meta">${option.networkCount} overlaps</span>
                  </article>
                `
              )
              .join("")}
          </div>
        </section>
      `;
    })
    .join("");
}

function renderNetworks(networks) {
  if (!networks.length) {
    elements.networkTableBody.innerHTML = `
      <tr>
        <td colspan="7" class="empty-row">No nearby access points were returned by nmcli.</td>
      </tr>
    `;
    return;
  }

  elements.networkTableBody.innerHTML = networks
    .map(
      (network) => `
        <tr class="${network.active ? "active-row" : ""}">
          <td>
            <div class="ssid-cell">
              <strong>${escapeHtml(network.ssidLabel)}</strong>
              <span>${escapeHtml(network.bssid || "Unknown BSSID")}</span>
            </div>
          </td>
          <td><span class="table-pill">${escapeHtml(network.band)}</span></td>
          <td>${network.channel || "?"}</td>
          <td>
            <div class="signal-cell">
              <div class="signal-track">
                <span class="signal-fill" style="width:${Math.max(8, network.signal || 0)}%"></span>
              </div>
              <span>${network.signal || 0}%</span>
            </div>
          </td>
          <td>${network.rateMbps ? `${network.rateMbps} Mbit/s` : "Unknown"}</td>
          <td>${escapeHtml(network.security)}</td>
          <td>${network.active ? `<span class="flag flag-current">Connected</span>` : "Nearby"}</td>
        </tr>
      `
    )
    .join("");
}

function renderError(message) {
  elements.heroSummary.textContent = message;
  elements.noteChips.innerHTML = chipMarkup("The interface could not complete a live Wi-Fi scan.");
  elements.scanHealth.textContent = "Scan failed";
  elements.currentConnection.innerHTML = `
    <article class="empty-state">
      <h3>Scan unavailable</h3>
      <p>${escapeHtml(message)}</p>
    </article>
  `;
  elements.bandSummary.innerHTML = "";
  elements.channelRecommendations.innerHTML = "";
  elements.networkTableBody.innerHTML = `
    <tr>
      <td colspan="7" class="empty-row">${escapeHtml(message)}</td>
    </tr>
  `;
  setStatus(message, "error");
}

function buildHeroSummary(snapshot) {
  const currentConnection = snapshot.currentConnection;
  const bestBand = snapshot.bestBand;

  if (!currentConnection && bestBand) {
    return `${bestBand.band} currently looks like the quietest band in range. Connect to any network to compare it against your active link.`;
  }

  if (!currentConnection) {
    return "No active Wi-Fi connection was detected, but the scanner can still map nearby networks and their band usage.";
  }

  const currentBandSummary = snapshot.bandSummary.find((band) => band.band === currentConnection.band);
  const bestChannel = currentBandSummary && currentBandSummary.bestChannels[0];

  if (bestBand && bestBand.band !== currentConnection.band) {
    const supportHint = bestBand.band === "6 GHz" ? " if your hardware supports it" : "";
    return `You are on ${currentConnection.band} channel ${currentConnection.channel}. The scan suggests ${bestBand.band} is less congested right now${supportHint}.`;
  }

  if (bestChannel && bestChannel.channel !== currentConnection.channel) {
    return `You are on ${currentConnection.band} channel ${currentConnection.channel}. Staying on this band is reasonable, but channel ${bestChannel.channel} looks cleaner.`;
  }

  return `You are on ${currentConnection.band} channel ${currentConnection.channel}, and it already sits near the calm side of the local channel map.`;
}

function statCard(label, value) {
  return `
    <article class="stat-card">
      <span class="stat-label">${escapeHtml(String(label))}</span>
      <strong class="stat-value">${escapeHtml(String(value))}</strong>
    </article>
  `;
}

function chipMarkup(text) {
  return `<span class="note-chip">${escapeHtml(text)}</span>`;
}

function setBusyState(isBusy) {
  elements.refreshButton.disabled = isBusy;
  elements.refreshButton.textContent = isBusy ? "Scanning..." : "Refresh scan";
}

function setStatus(message, tone) {
  elements.statusMessage.textContent = message;
  elements.statusMessage.dataset.tone = tone;
}

function formatScore(value) {
  return Number.isFinite(value) ? value.toFixed(1) : "0.0";
}

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
