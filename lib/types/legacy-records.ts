/**
 * Record shapes of the pre-server browser database (`MAIC-Database`).
 *
 * Types only. Courses and chats saved by earlier builds can still carry these
 * shapes (the document store's lazy migration and the chat-session reader
 * normalize them), so the types stay after the browser database itself and its
 * one-way importer were removed.
 */

import type {
  AudioFileRecord,
  AutoVoiceCacheRecord,
  MediaFileRecord,
  Snapshot,
  VoiceProfileRecord,
} from '@/lib/device-storage/database';
import type { Action } from '@/lib/types/action';
import type {
  SessionConfig,
  SessionStatus,
  SessionType,
  ToolCallRecord,
  ToolCallRequest,
} from '@/lib/types/chat';
import type { FolderRecord } from '@/lib/types/folder';
import type { SceneOutline } from '@/lib/types/generation';
import type {
  GeneratedAgentConfig,
  SceneContent,
  SceneType,
  VideoManifest,
  Whiteboard,
} from '@/lib/types/stage';
import type { VoiceDesign } from '@/lib/audio/voice-design';
import type { UIMessage } from '@/lib/ai/core';

export type {
  AudioFileRecord,
  AutoVoiceCacheRecord,
  FolderRecord,
  MediaFileRecord,
  Snapshot,
  VoiceProfileRecord,
};

/** Image bytes 1.1.x staged between upload and generation. Never imported. */
export interface ImageFileRecord {
  id: string;
  blob: Blob | ArrayBuffer;
  filename: string;
  mimeType: string;
  size: number;
  createdAt: number;
}

/**
 * Stage table - Course basic info
 */
export interface StageRecord {
  id: string; // Primary key
  name: string;
  description?: string;
  createdAt: number; // timestamp
  updatedAt: number; // timestamp
  languageDirective?: string;
  style?: string;
  currentSceneId?: string;
  agentIds?: string[]; // Agent IDs selected at creation time
  videoManifest?: VideoManifest; // Generated video request manifest; non-indexed
  interactiveMode?: boolean; // Interactive Mode flag; non-indexed
  taskEngineMode?: boolean; // Vocational Task Engine flag; non-indexed
  generatedAgentConfigs?: GeneratedAgentConfig[]; // Editor-authored agent roster snapshot
}

/**
 * Stage→folder membership as browser storage kept it: one row per course, and a
 * missing row (or `folderId === undefined`) means unfiled. Folders and
 * membership are server data now; these rows are importer input.
 */
export interface StageFolderMembership {
  stageId: string; // Primary key (FK -> DocumentStore stage id)
  folderId?: string; // FK -> folders.id; undefined = unfiled
  updatedAt: number; // timestamp
}

/**
 * Scene table - Scene/page data
 */
export interface SceneRecord {
  id: string; // Primary key
  stageId: string; // Foreign key -> stages.id
  type: SceneType;
  title: string;
  order: number; // Display order
  content: SceneContent; // Stored as JSON
  actions?: Action[]; // Stored as JSON
  whiteboard?: Whiteboard[]; // Stored as JSON
  createdAt: number;
  updatedAt: number;
}

/**
 * ChatSession table - Chat session data
 */
export interface ChatSessionRecord {
  id: string; // PK (session id)
  stageId: string; // FK -> stages.id
  type: SessionType;
  title: string;
  status: SessionStatus;
  messages: UIMessage[]; // JSON-safe serialized messages
  config: SessionConfig;
  toolCalls: ToolCallRecord[];
  pendingToolCalls: ToolCallRequest[];
  createdAt: number;
  updatedAt: number;
  sceneId?: string;
  lastActionIndex?: number;
}

/** Rows of the retired editor right-rail table, kept in the schema so old databases open. */
export interface LegacyAgentEditSessionRecord {
  id: string;
  stageId: string;
  title: string;
  messages: unknown[];
  createdAt: number;
  updatedAt: number;
}

/**
 * PlaybackState table - Playback state snapshot (at most one per stage)
 */
export interface PlaybackStateRecord {
  stageId: string; // PK
  sceneIndex: number;
  actionIndex: number;
  consumedDiscussions: string[];
  updatedAt: number;
}

/**
 * StageOutlines table - Persisted outlines for resume-on-refresh
 */
export interface StageOutlinesRecord {
  stageId: string; // Primary key (FK -> stages.id)
  outlines: SceneOutline[];
  // True once generation finished for this stage. Gates resume-on-mount so an
  // edited (e.g. slide-deleted) finished deck is not treated as "interrupted"
  // and regenerated. Optional for backward compat with pre-existing records.
  generationComplete?: boolean;
  createdAt: number;
  updatedAt: number;
}

/**
 * GeneratedAgent table - AI-generated agent profiles, from before the roster
 * moved onto the stage document (`stage.generatedAgentConfigs`).
 */
export interface GeneratedAgentRecord {
  id: string; // PK: agent ID (e.g. "gen-abc123")
  stageId: string; // FK -> stages.id
  name: string;
  role: string; // 'teacher' | 'assistant' | 'student'
  persona: string;
  avatar: string;
  color: string;
  priority: number;
  voiceDesign?: VoiceDesign; // 3-layer vocal descriptor for auto voice
  createdAt: number;
}
