// SPDX-License-Identifier: AGPL-3.0-only
// Projects, folders and proofs. Realtime events patch these maps directly (no refetch per event).
import { create } from 'zustand';
import type { Folder, Project, ProjectMember, Proof, Version } from '@opensuite/proof-shared';
import { api } from './api';

export interface ProjectDetail {
  project: Project;
  folders: Folder[];
  members: ProjectMember[];
}

interface ProjectsState {
  projects: Project[] | null;
  details: Record<string, ProjectDetail>;
  /** Proofs by project id (all folders). */
  proofs: Record<string, Proof[]>;
  /** Render progress by version id (0..1), while a version is being prepared. */
  /** Render progress by version id (a Map, so ids from events never touch object keys). */
  progress: Map<string, number>;
  loadProjects(): Promise<void>;
  loadProject(id: string): Promise<ProjectDetail>;
  loadProofs(projectId: string): Promise<void>;
  upsertProject(p: Omit<Project, 'myRole'> & { myRole?: Project['myRole'] }): void;
  removeProject(id: string): void;
  upsertFolder(f: Folder): void;
  removeFolder(projectId: string, folderId: string): void;
  upsertProof(p: Proof): void;
  removeProof(projectId: string, proofId: string): void;
  versionChanged(v: Version): void;
}

const sortProofs = (list: Proof[]) =>
  [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));

export const useProjects = create<ProjectsState>((set, get) => ({
  projects: null,
  details: {},
  proofs: {},
  progress: new Map(),

  async loadProjects() {
    const r = await api.get<{ items: Project[] }>('/projects');
    set({ projects: r.items });
  },

  async loadProject(id) {
    const d = await api.get<ProjectDetail>(`/projects/${id}`);
    set((s) => ({ details: { ...s.details, [id]: d } }));
    return d;
  },

  async loadProofs(projectId) {
    const r = await api.get<{ items: Proof[] }>(`/projects/${projectId}/proofs`);
    set((s) => ({ proofs: { ...s.proofs, [projectId]: r.items } }));
  },

  upsertProject(p) {
    set((s) => {
      const prev = s.projects?.find((x) => x.id === p.id) ?? s.details[p.id]?.project;
      // Events don't carry the receiver's role; keep the one we know.
      const merged = { ...p, myRole: p.myRole ?? prev?.myRole ?? 'viewer' } as Project;
      const projects = s.projects
        ? prev
          ? s.projects.map((x) => (x.id === p.id ? merged : x))
          : [merged, ...s.projects]
        : s.projects;
      const detail = s.details[p.id];
      return {
        projects,
        details: detail ? { ...s.details, [p.id]: { ...detail, project: merged } } : s.details,
      };
    });
  },

  removeProject(id) {
    set((s) => {
      const details = { ...s.details };
      delete details[id];
      return { projects: s.projects?.filter((p) => p.id !== id) ?? null, details };
    });
  },

  upsertFolder(f) {
    set((s) => {
      const d = s.details[f.projectId];
      if (!d) return s;
      const folders = d.folders.some((x) => x.id === f.id)
        ? d.folders.map((x) => (x.id === f.id ? f : x))
        : [...d.folders, f];
      return { details: { ...s.details, [f.projectId]: { ...d, folders } } };
    });
  },

  removeFolder(projectId, folderId) {
    const d = get().details[projectId];
    if (!d) return;
    // The server moves the folder's proofs to the top level and drops subfolders: reload.
    void get().loadProject(projectId);
    void get().loadProofs(projectId);
    set((s) => ({
      details: {
        ...s.details,
        [projectId]: { ...d, folders: d.folders.filter((f) => f.id !== folderId) },
      },
    }));
  },

  upsertProof(p) {
    set((s) => {
      const list = s.proofs[p.projectId];
      if (!list) return s;
      const next = list.some((x) => x.id === p.id)
        ? list.map((x) => (x.id === p.id ? p : x))
        : [p, ...list];
      return { proofs: { ...s.proofs, [p.projectId]: sortProofs(next) } };
    });
  },

  removeProof(projectId, proofId) {
    set((s) => {
      const list = s.proofs[projectId];
      if (!list) return s;
      return { proofs: { ...s.proofs, [projectId]: list.filter((p) => p.id !== proofId) } };
    });
  },

  versionChanged(v) {
    set((s) => {
      const progress = new Map(s.progress);
      if (v.renderStatus !== 'processing') progress.delete(v.id);
      const proofs: Record<string, Proof[]> = {};
      for (const [pid, list] of Object.entries(s.proofs))
        proofs[pid] = list.map((p) =>
          p.currentVersion?.id === v.id ? { ...p, currentVersion: v } : p,
        );
      return { proofs, progress };
    });
  },
}));

export function setRenderProgress(versionId: string, progress: number) {
  useProjects.setState((s) => ({ progress: new Map(s.progress).set(versionId, progress) }));
}
