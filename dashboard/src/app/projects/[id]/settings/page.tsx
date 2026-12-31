"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { AppShell } from "@/components/app-shell";
import { DeleteProjectModal } from "@/components/delete-project-modal";
import { Icon } from "@/components/icons";
import { buildInstallSnippet } from "@/lib/install";
import {
  replayApi,
  type AuditLogEntry,
  type DeletionRequest,
  type Member,
  type Project,
  type Role,
} from "@/lib/api";

const fieldStyle = {
  width: "100%",
  padding: "9px 12px",
  borderRadius: "9px",
  border: "1px solid var(--border)",
  background: "var(--field-bg)",
  color: "var(--field-text)",
  fontSize: "13px",
  marginTop: "6px",
};

const cardStyle = {
  padding: "22px",
  borderRadius: "14px",
  border: "1px solid var(--border)",
  background: "var(--surface)",
  display: "grid",
  gap: "14px",
};

export default function ProjectSettingsPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const projectId = Number(id);

  const [project, setProject] = useState<Project | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [deletions, setDeletions] = useState<DeletionRequest[]>([]);
  const [auditEntries, setAuditEntries] = useState<AuditLogEntry[]>([]);

  const [originsText, setOriginsText] = useState("");
  const [maskSelectorsText, setMaskSelectorsText] = useState("");
  const [blockSelectorsText, setBlockSelectorsText] = useState("");

  const [deleteUserId, setDeleteUserId] = useState("");
  const [newMemberEmail, setNewMemberEmail] = useState("");
  const [newMemberRole, setNewMemberRole] = useState<Role>("viewer");
  const [newMemberSso, setNewMemberSso] = useState("");

  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);

  const load = async () => {
    setError(null);
    try {
      const pRes = await replayApi.getProject(projectId);
      const p = pRes.project;
      setProject(p);
      setOriginsText((p.allowed_origins ?? []).join(", "));
      setMaskSelectorsText((p.mask_selectors ?? []).join(", "));
      setBlockSelectorsText((p.block_selectors ?? []).join(", "));

      const [mRes, dRes, aRes] = await Promise.allSettled([
        replayApi.listMembers(),
        replayApi.listDeletions(projectId),
        replayApi.listAuditLog(30),
      ]);
      if (mRes.status === "fulfilled") setMembers(mRes.value.members);
      if (dRes.status === "fulfilled") setDeletions(dRes.value.deletions);
      if (aRes.status === "fulfilled") setAuditEntries(aRes.value.entries);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load settings");
    }
  };

  useEffect(() => {
    if (Number.isInteger(projectId) && projectId > 0) void load();
  }, [projectId]);

  const splitList = (raw: string) => raw.split(",").map((s) => s.trim()).filter(Boolean);

  const handleSaveRules = async (e: FormEvent) => {
    e.preventDefault();
    if (!project) return;
    setStatus(null);
    setError(null);
    try {
      const updated = await replayApi.updateProject(projectId, {
        name: project.name,
        enabled: project.enabled,
        sample_rate: Number(project.sample_rate),
        masking_mode: project.masking_mode,
        phi: project.phi,
        require_consent: project.require_consent,
        retention_days: Number(project.retention_days),
        allowed_origins: splitList(originsText),
        mask_selectors: splitList(maskSelectorsText),
        block_selectors: splitList(blockSelectorsText),
      });
      setProject(updated.project);
      setStatus("Project rules saved & written to audit_log.");
      const aRes = await replayApi.listAuditLog(30).catch(() => null);
      if (aRes) setAuditEntries(aRes.entries);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save rules");
    }
  };

  const handleRotateKey = async () => {
    setStatus(null);
    setError(null);
    try {
      const res = await replayApi.rotateKey(projectId);
      setProject((prev) => (prev ? { ...prev, project_key: res.key.project_key } : prev));
      setStatus("Project key rotated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to rotate key");
    }
  };

  const handleDeleteUser = async (e: FormEvent) => {
    e.preventDefault();
    if (!deleteUserId.trim()) return;
    setStatus(null);
    setError(null);
    try {
      const res = await replayApi.deleteUser(projectId, deleteUserId.trim());
      setDeleteUserId("");
      setStatus(`GDPR deletion queued (#${res.request_id}) → Kafka replay.deletes.v1.`);
      const dRes = await replayApi.listDeletions(projectId);
      setDeletions(dRes.deletions);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to queue deletion");
    }
  };

  const handleAddMember = async (e: FormEvent) => {
    e.preventDefault();
    if (!newMemberEmail.trim()) return;
    setStatus(null);
    setError(null);
    try {
      await replayApi.addMember(newMemberEmail.trim(), newMemberRole, newMemberSso.trim() || undefined);
      setNewMemberEmail("");
      setNewMemberSso("");
      setStatus("Member added.");
      const mRes = await replayApi.listMembers();
      setMembers(mRes.members);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add member");
    }
  };

  const snippet = project ? buildInstallSnippet(project.project_key) : "";

  const handleCopyCode = async () => {
    if (!snippet) return;
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Could not copy code automatically. Please select and copy manually.");
    }
  };

  return (
    <AppShell projectId={projectId} projectName={project?.name} activeTab="settings">
      <div style={{ display: "grid", gap: "22px" }}>
        <div>
          <h1 style={{ margin: 0, font: '800 28px/1.2 "Manrope", sans-serif', letterSpacing: "-0.7px" }}>Settings &amp; Governance</h1>
          <p style={{ margin: "4px 0 0", fontSize: "14px", color: "var(--text-secondary)" }}>
            Backed by Postgres <code>projects</code>, <code>users</code>, <code>deletion_requests</code> &amp; <code>audit_log</code>
          </p>
        </div>

        {status && <div style={{ padding: "10px 14px", borderRadius: "10px", border: "1px solid #b5e4cf", background: "#eefaf4", color: "#1d6c4d", fontSize: "13px" }}>{status}</div>}
        {error && <div style={{ padding: "10px 14px", borderRadius: "10px", border: "1px solid #efc6cc", background: "#fff5f6", color: "#8d1d32", fontSize: "13px" }}>{error}</div>}

        {project && (
          <>
            <section style={cardStyle}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
                <h2 style={{ margin: 0, font: '700 17px "Manrope", sans-serif' }}>Project Key &amp; Install Snippet</h2>
                <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="button button-quiet button-small"
                    style={{ border: "1px solid var(--border)", color: "var(--text-primary)" }}
                    onClick={() => void handleCopyCode()}
                  >
                    <Icon name={copied ? "check" : "copy"} />
                    {copied ? "Copied!" : "Copy code"}
                  </button>
                  <button type="button" className="button button-danger button-small" onClick={() => void handleRotateKey()}>
                    Rotate Key
                  </button>
                </div>
              </div>
              <pre style={{ margin: 0, padding: "14px 16px", borderRadius: "10px", background: "#141827", color: "#c9c4ff", fontFamily: "monospace", fontSize: "12px", lineHeight: 1.6, overflowX: "auto" }}>
                {snippet}
              </pre>
            </section>

            <form onSubmit={(e) => void handleSaveRules(e)} style={cardStyle}>
              <h2 style={{ margin: 0, font: '700 17px "Manrope", sans-serif' }}>Recording &amp; Privacy Rules</h2>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "14px" }}>
                <label style={{ fontSize: "12px", color: "var(--text-secondary)", fontWeight: 600 }}>
                  Project Name
                  <input value={project.name} onChange={(e) => setProject({ ...project, name: e.target.value })} style={fieldStyle} />
                </label>
                <label style={{ fontSize: "12px", color: "var(--text-secondary)", fontWeight: 600 }}>
                  Masking Mode
                  <select value={project.masking_mode} onChange={(e) => setProject({ ...project, masking_mode: e.target.value as Project["masking_mode"] })} style={fieldStyle}>
                    <option value="strict">strict</option>
                    <option value="inputs">inputs</option>
                    <option value="off">off</option>
                  </select>
                </label>
                <label style={{ fontSize: "12px", color: "var(--text-secondary)", fontWeight: 600 }}>
                  Sample Rate (0–100%)
                  <input type="number" min={0} max={100} value={project.sample_rate} onChange={(e) => setProject({ ...project, sample_rate: Number(e.target.value) })} style={fieldStyle} />
                </label>
                <label style={{ fontSize: "12px", color: "var(--text-secondary)", fontWeight: 600 }}>
                  Retention Days (1–365)
                  <input type="number" min={1} max={365} value={project.retention_days} onChange={(e) => setProject({ ...project, retention_days: Number(e.target.value) })} style={fieldStyle} />
                </label>
                <label style={{ fontSize: "12px", color: "var(--text-secondary)", fontWeight: 600, gridColumn: "1 / -1" }}>
                  Allowed Origins (comma separated)
                  <input value={originsText} onChange={(e) => setOriginsText(e.target.value)} style={fieldStyle} />
                </label>
                <label style={{ fontSize: "12px", color: "var(--text-secondary)", fontWeight: 600 }}>
                  Mask Selectors
                  <input value={maskSelectorsText} onChange={(e) => setMaskSelectorsText(e.target.value)} placeholder=".ssn, .card" style={fieldStyle} />
                </label>
                <label style={{ fontSize: "12px", color: "var(--text-secondary)", fontWeight: 600 }}>
                  Block Selectors
                  <input value={blockSelectorsText} onChange={(e) => setBlockSelectorsText(e.target.value)} placeholder=".private-panel" style={fieldStyle} />
                </label>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "20px", fontSize: "13px" }}>
                <label style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <input type="checkbox" checked={project.enabled} onChange={(e) => setProject({ ...project, enabled: e.target.checked })} /> Recording Enabled
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <input type="checkbox" checked={project.phi} onChange={(e) => setProject({ ...project, phi: e.target.checked })} /> PHI Strict Mode
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <input type="checkbox" checked={project.require_consent} onChange={(e) => setProject({ ...project, require_consent: e.target.checked })} /> Require Consent
                </label>
              </div>
              <div>
                <button type="submit" className="button button-primary button-small">Save Rules</button>
              </div>
            </form>
          </>
        )}

        <section style={cardStyle}>
          <h2 style={{ margin: 0, font: '700 17px "Manrope", sans-serif' }}>Workspace Members (RBAC)</h2>
          <form onSubmit={(e) => void handleAddMember(e)} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "10px" }}>
            <input value={newMemberEmail} onChange={(e) => setNewMemberEmail(e.target.value)} placeholder="teammate@company.com" style={{ ...fieldStyle, marginTop: 0 }} />
            <select value={newMemberRole} onChange={(e) => setNewMemberRole(e.target.value as Role)} style={{ ...fieldStyle, marginTop: 0 }}>
              <option value="viewer">viewer</option>
              <option value="member">member</option>
              <option value="admin">admin</option>
              <option value="owner">owner</option>
            </select>
            <input value={newMemberSso} onChange={(e) => setNewMemberSso(e.target.value)} placeholder="sso_subject (optional)" style={{ ...fieldStyle, marginTop: 0 }} />
            <button type="submit" className="button button-dark button-small">+ Add Member</button>
          </form>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left", fontSize: "13px" }}>
              <thead>
                <tr style={{ borderBottom: "1px solid var(--border)", color: "var(--text-secondary)", fontSize: "12px" }}>
                  <th style={{ padding: "8px 0" }}>Email</th>
                  <th style={{ padding: "8px 0" }}>Role</th>
                  <th style={{ padding: "8px 0" }}>SSO Subject</th>
                </tr>
              </thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.id} style={{ borderBottom: "1px solid var(--border-soft)" }}>
                    <td style={{ padding: "8px 0" }}>{m.email}</td>
                    <td style={{ padding: "8px 0", textTransform: "uppercase", color: "var(--purple)", fontWeight: 700, fontSize: "11px" }}>{m.role}</td>
                    <td style={{ padding: "8px 0", fontFamily: "monospace", fontSize: "12px", color: "var(--text-muted)" }}>{m.sso_subject ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section style={cardStyle}>
          <h2 style={{ margin: 0, font: '700 17px "Manrope", sans-serif' }}>GDPR Deletion Requests</h2>
          <form onSubmit={(e) => void handleDeleteUser(e)} style={{ display: "flex", flexWrap: "wrap", gap: "10px" }}>
            <input value={deleteUserId} onChange={(e) => setDeleteUserId(e.target.value)} placeholder="user_id_hash to erase" style={{ ...fieldStyle, marginTop: 0, flex: "1 1 260px" }} />
            <button type="submit" className="button button-danger button-small">Queue Deletion</button>
          </form>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left", fontSize: "12px" }}>
              <thead>
                <tr style={{ borderBottom: "1px solid var(--border)", color: "var(--text-secondary)" }}>
                  <th style={{ padding: "8px 0" }}>ID</th>
                  <th style={{ padding: "8px 0" }}>Subject</th>
                  <th style={{ padding: "8px 0" }}>Status</th>
                  <th style={{ padding: "8px 0" }}>Requested</th>
                  <th style={{ padding: "8px 0" }}>Completed</th>
                </tr>
              </thead>
              <tbody>
                {deletions.length === 0 ? (
                  <tr><td colSpan={5} style={{ padding: "12px 0", color: "var(--text-muted)" }}>No deletion requests yet.</td></tr>
                ) : deletions.map((d) => (
                  <tr key={d.id} style={{ borderBottom: "1px solid var(--border-soft)" }}>
                    <td style={{ padding: "8px 0", fontFamily: "monospace" }}>#{d.id}</td>
                    <td style={{ padding: "8px 0", fontFamily: "monospace" }}>{d.subject_type}: {d.subject_id}</td>
                    <td style={{ padding: "8px 0" }}>{d.status}</td>
                    <td style={{ padding: "8px 0", color: "var(--text-muted)" }}>{new Date(d.requested_at).toLocaleString()}</td>
                    <td style={{ padding: "8px 0", color: "var(--text-muted)" }}>{d.completed_at ? new Date(d.completed_at).toLocaleString() : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section style={cardStyle}>
          <h2 style={{ margin: 0, font: '700 17px "Manrope", sans-serif' }}>Audit Log</h2>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left", fontSize: "12px" }}>
              <thead>
                <tr style={{ borderBottom: "1px solid var(--border)", color: "var(--text-secondary)" }}>
                  <th style={{ padding: "8px 0" }}>Time</th>
                  <th style={{ padding: "8px 0" }}>Actor</th>
                  <th style={{ padding: "8px 0" }}>Action</th>
                  <th style={{ padding: "8px 0" }}>Target</th>
                </tr>
              </thead>
              <tbody>
                {auditEntries.length === 0 ? (
                  <tr><td colSpan={4} style={{ padding: "12px 0", color: "var(--text-muted)" }}>No audit entries yet.</td></tr>
                ) : auditEntries.map((a) => (
                  <tr key={a.id} style={{ borderBottom: "1px solid var(--border-soft)" }}>
                    <td style={{ padding: "8px 0", color: "var(--text-muted)" }}>{new Date(a.at).toLocaleString()}</td>
                    <td style={{ padding: "8px 0" }}>{a.actor_email ?? a.actor_id ?? "system"}</td>
                    <td style={{ padding: "8px 0", fontFamily: "monospace", color: "var(--purple)" }}>{a.action}</td>
                    <td style={{ padding: "8px 0", fontFamily: "monospace", color: "var(--text-secondary)" }}>{a.target}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {project && (
          <section style={{ ...cardStyle, borderColor: "#efc6cc" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
              <div>
                <h2 style={{ margin: 0, font: '700 17px "Manrope", sans-serif', color: "#a52c40" }}>Danger Zone</h2>
                <p style={{ margin: "4px 0 0", fontSize: "13px", color: "var(--text-secondary)" }}>
                  Permanently delete <b>{project.name}</b> and invalidate its project key.
                </p>
              </div>
              <button
                type="button"
                className="button button-danger button-small"
                onClick={() => setDeleteModalOpen(true)}
              >
                <Icon name="trash" /> Delete project
              </button>
            </div>
          </section>
        )}
      </div>

      <DeleteProjectModal
        project={deleteModalOpen ? project : null}
        onClose={() => setDeleteModalOpen(false)}
        onDeleted={() => router.push("/projects")}
      />
    </AppShell>
  );
}
