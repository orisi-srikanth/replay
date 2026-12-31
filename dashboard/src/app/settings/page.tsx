"use client";

import { useEffect, useState, type FormEvent } from "react";
import { AppShell } from "@/components/app-shell";
import { replayApi, type AuditLogEntry, type Me, type Member, type Role } from "@/lib/api";

export default function WorkspaceSettingsPage() {
  const [me, setMe] = useState<Me | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [auditEntries, setAuditEntries] = useState<AuditLogEntry[]>([]);
  const [newEmail, setNewEmail] = useState("");
  const [newRole, setNewRole] = useState<Role>("viewer");
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    try {
      const meRes = await replayApi.getMe();
      setMe(meRes.me);
      const [mRes, aRes] = await Promise.allSettled([
        replayApi.listMembers(),
        replayApi.listAuditLog(40),
      ]);
      if (mRes.status === "fulfilled") setMembers(mRes.value.members);
      if (aRes.status === "fulfilled") setAuditEntries(aRes.value.entries);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load settings");
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleAddMember = async (e: FormEvent) => {
    e.preventDefault();
    if (!newEmail.trim()) return;
    setStatus(null);
    setError(null);
    try {
      await replayApi.addMember(newEmail.trim(), newRole);
      setNewEmail("");
      setStatus("Member invited to workspace.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add member");
    }
  };

  const canManage = me?.role === "admin" || me?.role === "owner";

  return (
    <AppShell activeTab="settings" breadcrumbLabel="Settings">
      <div className="page-heading">
        <div>
          <span className="eyebrow">PREFERENCES</span>
          <h1>Workspace Settings</h1>
          <p>Organization profile, team access, and activity audit log.</p>
        </div>
      </div>

      {status && <div className="form-message success" role="status">{status}</div>}
      {error && <div className="form-message error" role="alert">{error}</div>}

      <div className="detail-grid" style={{ marginTop: "18px" }}>
        <section className="detail-card">
          <div className="detail-card-heading">
            <div>
              <h2>Organization</h2>
              <p>Active workspace linked to your account.</p>
            </div>
          </div>
          <dl className="detail-list">
            <div><dt>Workspace name</dt><dd>{me?.org_name ?? "—"}</dd></div>
            <div><dt>Your name</dt><dd>{me?.full_name ?? "—"}</dd></div>
            <div><dt>Email</dt><dd>{me?.email ?? "—"}</dd></div>
            <div><dt>Role</dt><dd style={{ textTransform: "uppercase", color: "var(--purple)" }}>{me?.role ?? "—"}</dd></div>
          </dl>
        </section>

        <section className="detail-card">
          <div className="detail-card-heading">
            <div>
              <h2>Members ({members.length})</h2>
              <p>Role-based access across all projects.</p>
            </div>
          </div>
          {canManage && (
            <form onSubmit={(e) => void handleAddMember(e)} style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginTop: "14px" }}>
              <input
                className="text-input"
                style={{ flex: "1 1 180px", height: "38px" }}
                placeholder="teammate@company.com"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
              />
              <select
                className="text-input select-input"
                style={{ width: "110px", height: "38px" }}
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as Role)}
              >
                <option value="viewer">viewer</option>
                <option value="member">member</option>
                <option value="admin">admin</option>
                <option value="owner">owner</option>
              </select>
              <button type="submit" className="button button-primary button-small" style={{ minHeight: "38px" }}>
                Add
              </button>
            </form>
          )}
          <dl className="detail-list">
            {members.map((m) => (
              <div key={m.id}>
                <dt>{m.email}</dt>
                <dd style={{ textTransform: "uppercase", color: "var(--purple)" }}>{m.role}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>

      <section className="projects-panel">
        <div className="panel-heading">
          <div>
            <h2>Audit Log</h2>
            <p>Recent workspace actions recorded automatically.</p>
          </div>
        </div>
        <dl className="detail-list">
          {auditEntries.length === 0 ? (
            <div><dt>No audit entries yet.</dt><dd /></div>
          ) : auditEntries.map((a) => (
            <div key={a.id}>
              <dt>
                <b>{a.action}</b> · {a.target}
                <br />
                <small style={{ color: "var(--text-muted)" }}>{a.actor_email ?? "system"}</small>
              </dt>
              <dd>{new Date(a.at).toLocaleString()}</dd>
            </div>
          ))}
        </dl>
      </section>
    </AppShell>
  );
}
