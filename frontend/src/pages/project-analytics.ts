import { icon } from "../components/icons";
import { projectDashboardShell } from "../components/layout";
import { installSdkCard } from "../components/project-cards";
import type {
  MetadataBreakdown,
  Project,
  ProjectAnalytics,
  SessionDetail,
  SessionSummary,
  User,
} from "../types";
import { escapeHtml, formatDuration, safeRecordedPageUrl } from "../utils/format";

function sessionLink(projectId: string, session: SessionSummary): string {
  return `#/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(session.session_id)}`;
}

function sessionRow(projectId: string, session: SessionSummary): string {
  const started = new Date(session.started_at);
  const page = session.page_url ? safeRecordedPageUrl(session.page_url) : "Page URL unavailable";
  const visitor = session.pseudonymous_user_id ? session.pseudonymous_user_id : "Anonymous";
  const environment = `${visitor} · ${session.device_category} · ${session.browser_name} ${session.browser_version} · ${session.os_name} ${session.os_version}`;
  const statusClass = session.recording_status.toLowerCase();
  return `<div class="recording-row-item"><a class="recording-row" href="${sessionLink(projectId, session)}"><span class="recording-main"><b>${escapeHtml(session.session_id)}</b><small>${escapeHtml(page)}</small><small class="recording-environment">${escapeHtml(environment)}</small></span><span class="recording-status recording-status-${statusClass}">${escapeHtml(session.recording_status)}</span><span>${started.toLocaleString()}</span><span>${formatDuration(session.duration_seconds)}</span><span>${session.click_count} clicks</span><span>${session.scroll_event_count} scrolls · ${session.scroll_depth_percent}% max</span><span>${session.total_event_count} events</span><span>${session.frustration_events} frustration events</span></a><button class="button button-outline button-small recording-delete-btn" type="button" data-delete-session="${escapeHtml(session.session_id)}" data-project-id="${escapeHtml(projectId)}" aria-label="Delete session ${escapeHtml(session.session_id)}" title="Delete session">${icon("trash")} Delete</button></div>`;
}

function recentSessionRow(projectId: string, session: SessionSummary): string {
  const started = new Date(session.started_at);
  const page = session.page_url ? safeRecordedPageUrl(session.page_url) : "Page URL unavailable";
  const visitor = session.pseudonymous_user_id ? session.pseudonymous_user_id : "Anonymous";
  const environment = `${visitor} · ${session.device_category} · ${session.browser_name} ${session.browser_version} · ${session.os_name} ${session.os_version}`;
  const statusClass = session.recording_status.toLowerCase();
  const clickLabel = session.click_count === 1 ? "click" : "clicks";
  return `<a class="recording-row recent-session-row" href="${sessionLink(projectId, session)}"><div class="recent-session-top"><span class="recording-main"><b>${escapeHtml(session.session_id)}</b><small>${escapeHtml(page)}</small><small class="recording-environment">${escapeHtml(environment)}</small></span><span class="recording-status recording-status-${statusClass}">${escapeHtml(session.recording_status)}</span></div><div class="recent-session-meta"><span>${started.toLocaleString()}</span><span>${formatDuration(session.duration_seconds)}</span><span>${session.click_count} ${clickLabel}</span><span>${session.scroll_event_count} scrolls · ${session.scroll_depth_percent}% max</span><span>${session.total_event_count} events</span><span>${session.frustration_events} frustration</span></div></a>`;
}

function metadataBreakdownMarkup(items: MetadataBreakdown[]): string {
  if (!items.length) {
    return `<p class="analytics-empty">No recorded session metadata yet.</p>`;
  }
  return `<ul class="metadata-breakdown-list">${items.map((item) => {
    const version = item.version && item.version !== "Unknown"
      ? ` <small>${escapeHtml(item.version)}</small>`
      : "";
    return `<li><span>${escapeHtml(item.name)}${version}</span><b>${item.sessions.toLocaleString()}</b></li>`;
  }).join("")}</ul>`;
}

export function projectOverview(
  user: User,
  project: Project,
  analytics: ProjectAnalytics,
): string {
  const trend = analytics.session_trends;
  const peak = Math.max(1, ...trend.map((item) => item.sessions));
  const hasSessions = analytics.total_sessions > 0;
  const trendMarkup = trend.length
    ? trend.map((item) => `<div class="trend-column" title="${escapeHtml(item.date)}: ${item.sessions} sessions"><span style="height:${Math.max(4, Math.round(item.sessions / peak * 100))}%"></span><small>${escapeHtml(item.date.slice(5))}</small></div>`).join("")
    : `<p class="analytics-empty">Session trends will appear after your first recorded session.</p>`;
  const pageMarkup = analytics.most_visited_pages.length
    ? `<ol class="page-rank-list">${analytics.most_visited_pages.map((page) => `<li><span>${escapeHtml(page.page_url)}</span><b>${page.views}</b></li>`).join("")}</ol>`
    : `<p class="analytics-empty">No page views recorded yet.</p>`;
  const recentMarkup = analytics.recent_sessions.length
    ? `<div class="recording-list recent-session-list">${analytics.recent_sessions.map((session) => recentSessionRow(project.id, session)).join("")}</div>`
    : `<div class="project-empty-state"><span>${icon("replay")}</span><h2>No recordings yet</h2><p>Once the SDK is installed and records a session, project analytics will appear here.</p><a class="button button-outline button-small" href="#/projects/${encodeURIComponent(project.id)}/settings">Install the SDK</a></div>`;
  const content = `<section class="dashboard-page project-dashboard-page"><div class="page-heading"><div><div class="eyebrow">PROJECT OVERVIEW</div><h1>${escapeHtml(project.name)}</h1><p>Analytics and visitor activity for ${escapeHtml(project.url)}.</p></div><a class="button button-primary" href="#/projects/${encodeURIComponent(project.id)}/recordings">${icon("replay")} View recordings</a></div><div class="metric-grid project-metric-grid"><article class="metric-card"><div class="metric-label">${icon("replay")} Total sessions</div><strong>${analytics.total_sessions.toLocaleString()}</strong><span>Recorded sessions for this project</span></article><article class="metric-card"><div class="metric-label">${icon("globe")} Page views</div><strong>${analytics.total_page_views.toLocaleString()}</strong><span>Page views received by the backend</span></article><article class="metric-card"><div class="metric-label">${icon("analytics")} Average duration</div><strong>${formatDuration(analytics.average_session_duration_seconds)}</strong><span>Based on recorded event timestamps</span></article><article class="metric-card"><div class="metric-label">${icon("click")} Total clicks</div><strong>${analytics.total_clicks.toLocaleString()}</strong><span>Tracked clicks in this project</span></article><article class="metric-card"><div class="metric-label">${icon("scroll")} Scroll depth</div><strong>${analytics.scroll_depth_percent}%</strong><span>Average maximum depth per session</span></article></div><div class="analytics-grid"><article class="detail-card"><div class="detail-card-heading"><div><h2>Session activity</h2><p>Sessions grouped by day from recorded page views.</p></div>${icon("analytics")}</div><div class="trend-chart">${trendMarkup}</div></article><article class="detail-card"><div class="detail-card-heading"><div><h2>Most visited pages</h2><p>Pages with recorded page-view events.</p></div>${icon("globe")}</div>${pageMarkup}</article><article class="detail-card"><div class="detail-card-heading"><div><h2>Devices</h2><p>Recorded device categories by session.</p></div>${icon("grid")}</div>${metadataBreakdownMarkup(analytics.device_breakdown)}</article><article class="detail-card"><div class="detail-card-heading"><div><h2>Browsers</h2><p>Recorded browsers and major versions.</p></div>${icon("grid")}</div>${metadataBreakdownMarkup(analytics.browser_breakdown)}</article><article class="detail-card"><div class="detail-card-heading"><div><h2>Operating systems</h2><p>Recorded operating systems and versions.</p></div>${icon("grid")}</div>${metadataBreakdownMarkup(analytics.operating_system_breakdown)}</article><article class="detail-card"><div class="detail-card-heading"><div><h2>Recent sessions</h2><p>${hasSessions ? "Latest recorded activity for this project." : "No session data is available yet."}</p></div><a class="text-link" href="#/projects/${encodeURIComponent(project.id)}/recordings">All recordings ${icon("arrow")}</a></div>${recentMarkup}</article></div></section>`;
  return projectDashboardShell(user, project, "dashboard", content);
}

export function projectRecordings(
  user: User,
  project: Project,
  sessions: SessionSummary[],
): string {
  const content = `<section class="dashboard-page project-dashboard-page"><div class="page-heading"><div><div class="eyebrow">SESSION REPLAY</div><h1>Recordings</h1><p>Recorded sessions for ${escapeHtml(project.name)}.</p></div></div>${sessions.length ? `<div class="recordings-panel"><div class="recording-row recording-header"><span>Session / page</span><span>Status</span><span>Started</span><span>Duration</span><span>Clicks</span><span>Scroll activity</span><span>Events</span><span>Frustration</span></div><div class="recording-list">${sessions.map((session) => sessionRow(project.id, session)).join("")}</div></div>` : `<div class="project-empty-state recordings-empty"><span>${icon("replay")}</span><h2>No recordings yet</h2><p>Sessions will appear here after the Brightcone SDK records events for this project.</p><a class="button button-outline button-small" href="#/projects/${encodeURIComponent(project.id)}/settings">SDK installation settings</a></div>`}</section>`;
  return projectDashboardShell(user, project, "recordings", content);
}

export function projectSettings(
  user: User,
  project: Project,
): string {
  const status = project.isActive === false ? "Inactive" : "Active";
  const allowedOriginsText = (project.allowedOrigins?.length ? project.allowedOrigins : [project.url]).join("\n");
  const enabled = project.enabled ?? true;
  const requireConsent = project.requireConsent ?? false;
  const phi = project.phi ?? true;
  const sampleRate = project.sampleRate ?? 100;
  const retentionDays = project.retentionDays ?? 30;
  const maskingMode = project.maskingMode ?? "strict";
  const maskSelectorsText = (project.maskSelectors ?? []).join("\n");
  const blockSelectorsText = (project.blockSelectors ?? []).join("\n");
  const rulesCard = `<article class="detail-card project-rules-card"><div class="detail-card-heading"><div><h2>Recording &amp; privacy rules</h2><p>Controls applied to how sessions are recorded for this project.</p></div>${icon("shield")}</div><form class="project-settings-form project-rules-form" data-project-rules-form><div class="rules-toggle-group"><label class="rules-toggle" for="rule-enabled"><input id="rule-enabled" name="enabled" type="checkbox"${enabled ? " checked" : ""} /><span><b>Recording enabled</b><small>Collect new sessions when the SDK is installed on your site.</small></span></label><label class="rules-toggle" for="rule-require-consent"><input id="rule-require-consent" name="requireConsent" type="checkbox"${requireConsent ? " checked" : ""} /><span><b>Require user consent</b><small>Wait until your app calls <code>replay('consent', true)</code> before starting recording.</small></span></label><label class="rules-toggle" for="rule-phi"><input id="rule-phi" name="phi" type="checkbox"${phi ? " checked" : ""} /><span><b>PHI / strict privacy mode</b><small>Apply strict masking protection for sensitive user information.</small></span></label></div><div class="rules-grid"><div><label class="field-label" for="rule-sample-rate">Sample rate (%)</label><input class="text-input" id="rule-sample-rate" name="sampleRate" type="number" min="0" max="100" step="1" value="${sampleRate}" required /><small class="field-hint">100 records every visit; 10 records about 1 in 10 visits.</small></div><div><label class="field-label" for="rule-retention-days">Retention (days)</label><input class="text-input" id="rule-retention-days" name="retentionDays" type="number" min="1" max="365" step="1" value="${retentionDays}" required /><small class="field-hint">Number of days recorded sessions are kept.</small></div></div><label class="field-label" for="rule-masking-mode">Masking mode</label><select class="text-input select-input" id="rule-masking-mode" name="maskingMode"><option value="strict"${maskingMode === "strict" ? " selected" : ""}>Strict — mask inputs and sensitive text</option><option value="inputs"${maskingMode === "inputs" ? " selected" : ""}>Inputs only — mask form fields</option><option value="off"${maskingMode === "off" ? " selected" : ""}>Off — minimal masking</option></select><label class="field-label" for="rule-mask-selectors">Mask selectors (one per line)</label><textarea class="text-input" id="rule-mask-selectors" name="maskSelectors" rows="3" placeholder=".card-number&#10;[data-private]">${escapeHtml(maskSelectorsText)}</textarea><small class="field-hint">Elements matching these CSS selectors have their text masked.</small><label class="field-label" for="rule-block-selectors">Block selectors (one per line)</label><textarea class="text-input" id="rule-block-selectors" name="blockSelectors" rows="3" placeholder=".payment-form&#10;.secret-panel">${escapeHtml(blockSelectorsText)}</textarea><small class="field-hint">Elements matching these CSS selectors are completely excluded from recordings.</small><div class="form-message rules-message" role="status" aria-live="polite"></div><button class="button button-primary button-small" type="submit">Save rules</button></form></article>`;
  const content = `<section class="dashboard-page project-dashboard-page"><div class="page-heading"><div><div class="eyebrow">PROJECT CONFIGURATION</div><h1>Settings</h1><p>Manage ${escapeHtml(project.name)}, its SDK key, and installation.</p></div><button class="button button-danger" type="button" data-delete-project="${escapeHtml(project.id)}">${icon("trash")} Delete project</button></div><article class="detail-card project-settings-card"><div class="detail-card-heading"><div><h2>Project details</h2><p>Changes apply only to this project.</p></div>${icon("settings")}</div><form class="project-settings-form" data-project-settings-form><label class="field-label" for="project-name">Project name</label><input class="text-input" id="project-name" name="name" value="${escapeHtml(project.name)}" required maxlength="200" /><label class="field-label" for="project-url">Website URL</label><input class="text-input" id="project-url" name="url" type="url" value="${escapeHtml(project.url)}" required /><label class="field-label" for="project-allowed-origins">Allowed origins (one per line)</label><textarea class="text-input" id="project-allowed-origins" name="allowedOrigins" rows="3" placeholder="https://example.com&#10;http://localhost:5173">${escapeHtml(allowedOriginsText)}</textarea><label class="field-label" for="project-industry">Industry</label><input class="text-input" id="project-industry" value="${escapeHtml(project.industry)}" disabled /><label class="field-label">Project status</label><p class="project-status"><span class="${status === "Active" ? "status-active" : "status-inactive"}"></span>${status}</p><div class="form-message settings-message" role="status" aria-live="polite"></div><button class="button button-primary button-small" type="submit">Save changes</button></form></article>${rulesCard}<article class="detail-card project-key-card"><div class="detail-card-heading"><div><h2>Project key</h2><p>Available only to this authenticated project owner.</p></div>${icon("key")}</div><div class="detail-list"><div><dt>Current key</dt><dd class="key-unavailable">Not available</dd></div></div><p class="key-note">${icon("lock")} The key is encrypted at rest and is never saved in browser storage.</p><div class="form-message key-action-message" role="status" aria-live="polite"></div></article>${installSdkCard(project)}<section class="project-danger-zone"><div><h2>Delete project</h2><p>This permanently deletes this project's settings, key, and recorded events.</p></div><button class="button button-danger button-small" type="button" data-delete-project="${escapeHtml(project.id)}">${icon("trash")} Delete project</button></section></section>`;
  return projectDashboardShell(user, project, "settings", content);
}

export function projectSessionReplay(
  user: User,
  project: Project,
  session: SessionDetail,
): string {
  const pageUrl = session.page_url
    ? safeRecordedPageUrl(session.page_url)
    : "Page URL unavailable";
  const frustrationEvents = session.events.filter((event) =>
    ["rage_click", "dead_click", "javascript_error", "unhandled_rejection"].includes(event.event_type),
  );
  const frustrationMarkup = frustrationEvents.length
    ? `${frustrationEvents.map((event) => `<li data-frustration-event data-event-type="${escapeHtml(event.event_type)}"><b>${escapeHtml(event.event_type.replace(/_/g, " "))}</b><span>${new Date(event.timestamp).toLocaleTimeString()}</span></li>`).join("")}<li class="analytics-empty" data-frustration-empty hidden></li>`
    : `<li class="analytics-empty" data-frustration-empty>No frustration events recorded for this session.</li>`;
  const statusClass = session.recording_status.toLowerCase();
  const visitor = session.pseudonymous_user_id ? session.pseudonymous_user_id : "Anonymous";
  const content = `<section class="dashboard-page project-dashboard-page"><div class="back-link"><a href="#/projects/${encodeURIComponent(project.id)}/recordings">← Back to recordings</a><span>${escapeHtml(session.session_id)}</span></div><div class="page-heading replay-heading"><div><div class="eyebrow">SESSION REPLAY</div><h1>Session replay</h1><p>Current page: <strong data-current-page-url>${escapeHtml(pageUrl)}</strong></p><div class="replay-session-summary"><span class="recording-status recording-status-${statusClass}">${escapeHtml(session.recording_status)}</span><span>Visitor ${escapeHtml(visitor)}</span><span>Started ${new Date(session.started_at).toLocaleString()}</span><span>${formatDuration(session.duration_seconds)}</span><span>${session.click_count} clicks</span><span>${session.scroll_event_count} scrolls</span><span>${session.total_event_count} recorded events</span></div></div><button class="button button-danger button-small" type="button" data-delete-session="${escapeHtml(session.session_id)}" data-project-id="${escapeHtml(project.id)}">${icon("trash")} Delete session</button></div><div class="replay-layout"><div class="replay-player-column"><div class="replay-viewport" data-replay-root><div class="replay-placeholder">${icon("replay")}<p>Loading recorded replay…</p></div></div><div class="replay-controls"><button class="button button-outline button-small" type="button" data-replay-restart disabled>Restart</button><button class="button button-primary button-small" type="button" data-replay-toggle disabled>Play</button><label>Speed <select class="text-input replay-speed" data-replay-speed disabled><option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="4">4×</option></select></label><span class="replay-time" data-replay-time>0:00 / ${formatDuration(session.duration_seconds)}</span></div><div class="replay-timeline-wrap"><div class="replay-timeline" data-replay-timeline><div class="replay-progress-line" data-replay-progress></div><div class="timeline-markers" data-timeline-markers></div><input type="range" min="0" max="100" value="0" aria-label="Seek through session replay" data-replay-seek disabled /></div><div class="timeline-legend"><span><i class="click-marker"></i> Click</span><span><i class="scroll-marker"></i> Scroll</span><span><i class="progress-marker"></i> Playback progress</span></div></div></div><aside class="replay-activity"><h2>Recorded scroll</h2><div class="scroll-activity-track"><span class="scroll-activity-thumb" data-scroll-thumb></span></div><strong data-scroll-depth>0% depth</strong><p>The rrweb player replays the recorded page position.</p></aside></div><article class="detail-card replay-activity-timeline"><div class="detail-card-heading"><div><h2>Session activity</h2><p>Select an event to seek the replay.</p></div></div><ol data-replay-activity-list><li class="analytics-empty">Loading recorded activity…</li></ol></article><article class="detail-card frustration-panel"><div class="frustration-panel-heading"><h2>Frustration Events</h2><select class="text-input select-input frustration-filter" data-frustration-filter aria-label="Filter frustration events"><option value="all" selected>All Events</option><option value="dead_click">Dead Clicks</option><option value="rage_click">Rage Clicks</option></select></div><ul>${frustrationMarkup}</ul></article><div class="form-message replay-message" role="status" aria-live="polite"></div></section>`;
  return projectDashboardShell(user, project, "recordings", content);
}
