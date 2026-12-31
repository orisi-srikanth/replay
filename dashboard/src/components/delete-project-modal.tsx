"use client";

import { useState } from "react";
import { replayApi, type Project } from "@/lib/api";
import { Icon } from "./icons";

interface DeleteProjectModalProps {
  project: Project | null;
  onClose: () => void;
  onDeleted: (projectId: number) => void;
}

export function DeleteProjectModal({ project, onClose, onDeleted }: DeleteProjectModalProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!project) return null;

  const handleConfirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await replayApi.deleteProject(project.id);
      onDeleted(project.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete project.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="delete-project-title" onClick={onClose}>
      <div className="project-modal" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="icon-button modal-close" aria-label="Close modal" onClick={onClose}>×</button>
        <div className="modal-icon delete-modal-icon"><Icon name="trash" /></div>
        <span className="eyebrow" style={{ color: "#a52c40" }}>DANGER ZONE</span>
        <h2 id="delete-project-title">Delete {project.name}?</h2>
        <p className="modal-intro">
          This permanently deletes the project, its saved segments, and invalidates its project key. This action cannot be undone.
        </p>

        {error && <div className="form-message error" role="alert">{error}</div>}

        <div className="modal-actions">
          <button type="button" className="button button-quiet" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="button button-danger"
            onClick={() => void handleConfirm()}
            disabled={busy}
          >
            <Icon name="trash" />
            {busy ? "Deleting…" : "Delete project"}
          </button>
        </div>
      </div>
    </div>
  );
}
