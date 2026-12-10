import {
  ALPHABET,
  computeLetterHeatmapColors,
  formatStopwatch,
  letterToNumber,
} from './a1z26.js';
import { ICONS } from './icons.js';
import { letterToMorse } from './morse.js';

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function closeRunStatsModal() {
  const modalRoot = document.getElementById('modal-root');
  const existing = modalRoot?.querySelector('[data-lb-stats-backdrop]');
  if (existing) {
    existing.remove();
  }
}

export function openRunStatsModal(entry, rank = null, cipherMode = 'a1z26') {
  if (!entry) return;
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return;

  closeRunStatsModal();

  const isMorse = cipherMode === 'morse';
  const letterAvgMs = entry.letterAvgMs && typeof entry.letterAvgMs === 'object' ? entry.letterAvgMs : null;
  const heatmap = computeLetterHeatmapColors(letterAvgMs);
  const formattedDate = new Date(entry.createdAt).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  const modeLabel = entry.mode === 'room' ? '1v1 Live Race' : 'Solo Speedrun';
  const elapsedMs = Number(entry.elapsedMs) || 0;
  const totalLetters = Number(entry.totalLetters) || 80;
  const speedCps =
    elapsedMs > 0
      ? totalLetters / (elapsedMs / 1000)
      : Number(entry.charsPerSec) || 0;
  const accuracyPct = Number(entry.accuracy) || 100;

  const timedLetters = ALPHABET.map((letter) => ({
    letter,
    codeLabel: isMorse ? letterToMorse(letter) : String(letterToNumber(letter)),
    avgMs: heatmap[letter]?.avgMs ?? null,
    heat: heatmap[letter],
  })).filter((item) => item.avgMs !== null);

  const sortedBySlowest = [...timedLetters].sort((a, b) => b.avgMs - a.avgMs);
  const sortedByFastest = [...timedLetters].sort((a, b) => a.avgMs - b.avgMs);
  const meanLetterMs =
    timedLetters.length > 0
      ? Math.round(timedLetters.reduce((sum, x) => sum + x.avgMs, 0) / timedLetters.length)
      : null;

  const mid = Math.floor(sortedByFastest.length / 2);
  const medianLetterMs =
    sortedByFastest.length === 0
      ? null
      : sortedByFastest.length % 2 === 1
        ? sortedByFastest[mid].avgMs
        : Math.round((sortedByFastest[mid - 1].avgMs + sortedByFastest[mid].avgMs) / 2);

  const tilesHtml = ALPHABET.map((letter) => {
    const codeLabel = isMorse ? letterToMorse(letter) : letterToNumber(letter);
    const tile = heatmap[letter];
    const hasMs = tile && tile.avgMs !== null;
    const msLabel = hasMs ? `${tile.avgMs} ms` : '—';
    let tileStyle = '';
    let subStyle = '';
    if (tile && tile.level !== 'none') {
      if (tile.level === 'normal') {
        tileStyle =
          'background-color:var(--bg-soft);border-color:var(--border-card);color:var(--text-primary);';
        subStyle = 'color:var(--text-secondary);';
      } else {
        tileStyle = `background-color:${tile.bg};border-color:${tile.border};color:${tile.text};`;
        subStyle = `color:${tile.subText};`;
      }
    }

    return `
      <div
        class="ref-tile run-stats-az-tile ${isMorse ? 'is-morse' : ''} ${tile?.level ? `is-heat-${tile.level}` : ''}"
        style="${tileStyle}"
        title="${hasMs ? `${letter} (${codeLabel}): ${tile.avgMs} ms avg` : `${letter} (${codeLabel}): not recorded`}"
      >
        <span class="ref-tile-num ${isMorse ? 'is-morse' : ''}" style="${subStyle}">${codeLabel}</span>
        <span class="ref-tile-letter">${letter}</span>
        <span class="run-stats-tile-ms tabular-nums" style="${subStyle}">${msLabel}</span>
      </div>
    `;
  }).join('');

  const dialog = document.createElement('div');
  dialog.id = 'lb-run-stats-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'lb-run-stats-title');
  dialog.className = 'modal-backdrop';
  dialog.dataset.lbStatsBackdrop = '1';

  dialog.innerHTML = `
    <div class="modal-panel run-stats-modal-panel" data-lb-stats-panel>
      <div class="modal-header run-stats-modal-header">
        <div style="min-width:0;">
          <h2 id="lb-run-stats-title" class="modal-title">
            ${rank ? `#${rank} · ` : ''}${escapeHtml(entry.playerName)}
          </h2>
          <p class="modal-subtitle">
            ${escapeHtml(modeLabel)} · ${escapeHtml(formattedDate)}
          </p>
        </div>
        <button type="button" class="soft-btn" aria-label="Close speedrun stats" data-lb-stats-close>
          ${ICONS.x()}
          <span>Close</span>
        </button>
      </div>

      <div class="modal-body-scroll run-stats-scroll-body" data-lb-stats-scroll>
        <div class="run-stats-summary-grid">
          <div class="completed-stat-box">
            <span class="completed-stat-label">Final Time</span>
            <span class="completed-stat-value tabular-nums">${formatStopwatch(elapsedMs)}</span>
          </div>
          <div class="completed-stat-box">
            <span class="completed-stat-label">Accuracy</span>
            <span class="completed-stat-value tabular-nums">${accuracyPct.toFixed(1)}%</span>
          </div>
          <div class="completed-stat-box">
            <span class="completed-stat-label">Speed</span>
            <span class="completed-stat-value tabular-nums">${speedCps.toFixed(2)} ch/s</span>
          </div>
        </div>

        <div class="run-stats-section">
          <div class="run-stats-section-head">
            <h3 class="run-stats-section-title">A–Z Letter Typed Time</h3>
            <span class="run-stats-section-sub tabular-nums">
              ${medianLetterMs !== null ? `Median ${medianLetterMs} ms` : 'Legacy entry'}
            </span>
          </div>
          ${
            timedLetters.length === 0
              ? '<p class="run-stats-legacy-note">Per-letter timing breakdown was not recorded for this earlier leaderboard run.</p>'
              : ''
          }
          <div class="ref-grid run-stats-az-grid ${isMorse ? 'is-morse' : ''}" data-testid="run-stats-az-grid">
            ${tilesHtml}
          </div>
          <div class="run-stats-heat-legend" aria-label="Speed color guide">
            <span class="heat-legend-item"><span class="heat-swatch is-normal"></span>Normal</span>
            <span class="heat-legend-item"><span class="heat-swatch is-yellow"></span>Slightly Slower</span>
            <span class="heat-legend-item"><span class="heat-swatch is-orange"></span>Slower</span>
            <span class="heat-legend-item"><span class="heat-swatch is-red"></span>Slowest</span>
          </div>
        </div>

        <div class="run-stats-section">
          <h3 class="run-stats-section-title">Letter Breakdown</h3>
          ${
            timedLetters.length > 0
              ? `
            <div class="run-stats-split-cards">
              <div class="run-stats-mini-card">
                <span class="run-stats-mini-heading">Slowest Letters</span>
                <ul class="run-stats-mini-list">
                  ${sortedBySlowest
                    .slice(0, 5)
                    .map(
                      (item) => `
                    <li class="run-stats-mini-row">
                      <span><strong class="font-mono">${item.letter}</strong> (${item.codeLabel})</span>
                      <span class="font-mono tabular-nums" style="font-weight:700;color:${item.heat.level === 'normal' ? 'var(--text-primary)' : item.heat.text};">${item.avgMs} ms</span>
                    </li>
                  `
                    )
                    .join('')}
                </ul>
              </div>
              <div class="run-stats-mini-card">
                <span class="run-stats-mini-heading">Fastest Letters</span>
                <ul class="run-stats-mini-list">
                  ${sortedByFastest
                    .slice(0, 5)
                    .map(
                      (item) => `
                    <li class="run-stats-mini-row">
                      <span><strong class="font-mono">${item.letter}</strong> (${item.codeLabel})</span>
                      <span class="font-mono tabular-nums" style="font-weight:700;color:var(--emerald-600);">${item.avgMs} ms</span>
                    </li>
                  `
                    )
                    .join('')}
                </ul>
              </div>
            </div>
            <div class="run-stats-extra-meta tabular-nums">
              <span>Mean Letter Time: <strong>${meanLetterMs} ms</strong></span>
              <span>Median Letter Time: <strong>${medianLetterMs} ms</strong></span>
              <span>Recorded Letters: <strong>${timedLetters.length} / 26</strong></span>
            </div>
          `
              : `
            <div class="run-stats-extra-meta tabular-nums">
              <span>Mode: <strong>${escapeHtml(modeLabel)}</strong></span>
              <span>Letters: <strong>${totalLetters}</strong></span>
              <span>Recorded: <strong>${escapeHtml(formattedDate)}</strong></span>
            </div>
          `
          }
        </div>
      </div>
    </div>
  `;

  const onEsc = (e) => {
    if (e.key === 'Escape') {
      closeWithCleanup();
    }
  };
  const closeWithCleanup = () => {
    window.removeEventListener('keydown', onEsc);
    dialog.remove();
  };

  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) closeWithCleanup();
  });
  dialog.querySelector('[data-lb-stats-close]')?.addEventListener('click', () => {
    closeWithCleanup();
  });
  window.addEventListener('keydown', onEsc);

  modalRoot.appendChild(dialog);
  dialog.querySelector('[data-lb-stats-close]')?.focus();
}

export function selectLeaderboardDisplayRows(
  entries = [],
  { maxEntries = 50, focusEntryId = null, beforeCount = 2, afterCount = 2 } = {}
) {
  const list = Array.isArray(entries) ? entries : [];
  if (focusEntryId) {
    const focusIdx = list.findIndex((item) => item?.id === focusEntryId);
    if (focusIdx >= 0) {
      const windowSize = beforeCount + 1 + afterCount;
      let start = 0;
      let end = list.length;
      if (list.length > windowSize) {
        start = Math.max(0, Math.min(focusIdx - beforeCount, list.length - windowSize));
        end = Math.min(list.length, start + windowSize);
      }
      return {
        isContextWindow: true,
        focusRank: focusIdx + 1,
        rows: list.slice(start, end).map((entry, offset) => ({
          entry,
          rank: start + offset + 1,
        })),
      };
    }
  }

  const limit = Math.max(1, Number(maxEntries) || 50);
  return {
    isContextWindow: false,
    focusRank: null,
    rows: list.slice(0, limit).map((entry, idx) => ({
      entry,
      rank: idx + 1,
    })),
  };
}

export function renderLeaderboardView(
  container,
  {
    entries = [],
    highlightEntryId = null,
    focusEntryId = null,
    maxEntries = 50,
    onRefresh,
    onStartSpeedrun,
    compact = false,
    isLoading = false,
    error = null,
    cipherMode = 'a1z26',
  }
) {
  const isMorse = cipherMode === 'morse';
  const { isContextWindow, focusRank, rows } = selectLeaderboardDisplayRows(entries, {
    maxEntries,
    focusEntryId,
  });

  let bodyHtml = '';
  if (isLoading && rows.length === 0) {
    bodyHtml = `
      <div class="leaderboard-empty">
        ${ICONS.refreshCw('icon icon-spin')}
        <p class="mt-2 font-display" style="margin:0.5rem 0 0;font-size:0.875rem;font-weight:700;color:var(--text-primary);">
          Loading ${isMorse ? 'Morse ' : ''}global leaderboard…
        </p>
        <p style="margin:0.25rem 0 0;max-width:24rem;font-size:0.75rem;color:var(--text-secondary);">
          Fetching the fastest verified 80-letter ${isMorse ? 'Morse code ' : ''}speedruns.
        </p>
      </div>
    `;
  } else if (rows.length === 0) {
    bodyHtml = `
      <div class="leaderboard-empty">
        ${ICONS.trophy('var(--blue-400)')}
        <p class="mt-2 font-display" style="margin:0.375rem 0 0;font-size:0.875rem;font-weight:700;color:var(--text-primary);">
          No global ${isMorse ? 'Morse ' : ''}speedrun times recorded yet
        </p>
        <p style="margin:0.25rem 0 0;max-width:24rem;font-size:0.75rem;color:var(--text-secondary);">
          Complete a 5-phrase, 80-letter ${isMorse ? 'Morse code ' : ''}speedrun while signed in with Google to claim #1 worldwide.
        </p>
      </div>
    `;
  } else {
    const rowsHtml = rows
      .map(({ entry, rank }, idx) => {
        const isHighlighted = highlightEntryId === entry.id;
        const formattedDate = new Date(entry.createdAt).toLocaleDateString(undefined, {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        });
        const elapsedMs = Number(entry.elapsedMs) || 0;
        const speedCps =
          elapsedMs > 0
            ? (Number(entry.totalLetters) || 80) / (elapsedMs / 1000)
            : Number(entry.charsPerSec) || 0;
        return `
          <tr
            class="leaderboard-clickable-row ${isHighlighted ? 'is-highlighted' : ''}"
            data-lb-row-idx="${idx}"
            data-lb-rank="${rank}"
            tabindex="0"
            role="button"
            aria-label="Inspect speedrun stats for ${escapeHtml(entry.playerName)}, rank ${rank}"
          >
            <td class="col-rank tabular-nums">#${rank}</td>
            <td class="col-player">
              ${escapeHtml(entry.playerName)}
              ${isHighlighted ? '<span style="margin-left:0.25rem;font-size:0.75rem;font-weight:700;color:var(--blue-700);">(You)</span>' : ''}
            </td>
            <td class="col-time tabular-nums">${formatStopwatch(elapsedMs)}</td>
            <td class="col-metric tabular-nums">${speedCps.toFixed(2)} ch/s</td>
            <td class="col-metric tabular-nums">${Number(entry.accuracy).toFixed(1)}%</td>
            ${!compact ? `<td class="col-date tabular-nums">${escapeHtml(formattedDate)}</td>` : ''}
          </tr>
        `;
      })
      .join('');

    bodyHtml = `
      <div
        class="leaderboard-table-wrap ${isContextWindow ? 'is-locked-window' : ''}"
        ${isContextWindow ? 'data-lb-context-window="1"' : ''}
      >
        <table class="leaderboard-table ${compact ? 'is-compact' : ''}">
          <thead>
            <tr>
              <th>Rank</th>
              <th>Player</th>
              <th>Time</th>
              <th>Speed</th>
              <th>Accuracy</th>
              ${!compact ? '<th class="col-date">Date</th>' : ''}
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    `;
  }

  const titleText = compact
    ? isMorse
      ? 'Global Morse Top Times'
      : 'Global Top Times'
    : isMorse
      ? 'Global Morse Speedrun Leaderboard'
      : 'Global Speedrun Leaderboard';

  const subtitleText = isContextWindow
    ? `Your run at Rank #${focusRank} with nearby ranks · Click any run for stats`
    : `Top ${Math.max(1, Number(maxEntries) || 50)} · 5 balanced ${isMorse ? 'Morse ' : ''}phrases · Click any run for stats`;

  container.innerHTML = `
    <section
      aria-label="${titleText}"
      class="game-card leaderboard-card ${isContextWindow ? 'is-context-window' : ''}"
    >
      <div class="leaderboard-header">
        <div style="min-width:0;">
          <h2 class="leaderboard-title">${titleText}</h2>
          <p class="leaderboard-subtitle ${compact && !isContextWindow ? 'desktop-only' : ''}">
            ${subtitleText}
          </p>
        </div>
        <div class="leaderboard-actions">
          <button type="button" class="soft-btn" data-lb-refresh ${isLoading ? 'disabled' : ''}>
            ${ICONS.refreshCw(isLoading ? 'icon icon-spin' : 'icon')}
            <span>Refresh</span>
          </button>
          ${
            onStartSpeedrun && !compact
              ? '<button type="button" class="primary-btn" data-lb-start>New Speedrun</button>'
              : ''
          }
        </div>
      </div>
      ${
        error
          ? `<div class="leaderboard-error-note" role="status">${escapeHtml(error)}</div>`
          : ''
      }
      ${bodyHtml}
    </section>
  `;

  container.querySelector('[data-lb-refresh]')?.addEventListener('click', () => onRefresh?.());
  container.querySelector('[data-lb-start]')?.addEventListener('click', () => onStartSpeedrun?.());

  container.querySelectorAll('[data-lb-row-idx]').forEach((rowEl) => {
    const open = () => {
      const idx = Number(rowEl.dataset.lbRowIdx);
      const item = rows[idx];
      if (item) {
        openRunStatsModal(item.entry, item.rank, cipherMode);
      }
    };
    rowEl.addEventListener('click', open);
    rowEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
  });
}
