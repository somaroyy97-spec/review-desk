import { useCallback, useEffect, useRef, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabaseClient } from './supabaseClient';
import type { AppMode } from './apiClient';
import type { CollaboratorPresence, DraftSyncPayload, SimilarityReport, UserProfile } from '../types/reviewDesk';

interface UseReviewCollaborationOptions {
  mode: AppMode;
  wsEnabled?: boolean;
  actor: UserProfile | null;
  submissionId: string | null;
  versionId: string | null;
  onRemoteDraftUpdate: (payload: DraftSyncPayload) => void;
  onNewVersionArrived?: (info: { submissionId: string; versionNumber: number; versionId: string }) => void;
  onSimilarityUpdated?: (info: { submissionId: string; submissionVersionId: string; report: SimilarityReport }) => void;
}

const PRESENCE_PALETTE = ['#18794E', '#0F766E', '#B45309', '#1D4ED8'];

export function useReviewCollaboration({
  mode,
  wsEnabled = true,
  actor,
  submissionId,
  versionId,
  onRemoteDraftUpdate,
  onNewVersionArrived,
  onSimilarityUpdated,
}: UseReviewCollaborationOptions) {
  const [participants, setParticipants] = useState<CollaboratorPresence[]>([]);
  const [connectionState, setConnectionState] = useState<'connecting' | 'connected' | 'offline'>('connecting');
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const callbacksRef = useRef({ onRemoteDraftUpdate, onNewVersionArrived, onSimilarityUpdated });
  callbacksRef.current = { onRemoteDraftUpdate, onNewVersionArrived, onSimilarityUpdated };

  const roomId = versionId ? `review-desk:version:${versionId}` : null;

  useEffect(() => {
    if (!actor || !roomId || !versionId || actor.role !== 'reviewer') {
      setParticipants([]);
      return;
    }

    // Path A: Real Supabase Realtime Channel (Presence + Broadcast + Postgres Changes)
    if (mode === 'supabase' && supabaseClient) {
      const sb = supabaseClient;
      setConnectionState('connecting');
      const color =
        PRESENCE_PALETTE[
          Math.abs(actor.id.split('').reduce((a, c) => a + c.charCodeAt(0), 0)) % PRESENCE_PALETTE.length
        ];

      const channel = sb.channel(roomId, {
        config: {
          presence: { key: actor.id },
          broadcast: { self: false },
        },
      });

      channel
        .on('presence', { event: 'sync' }, () => {
          const state = channel.presenceState<CollaboratorPresence>();
          const list: CollaboratorPresence[] = [];
          for (const entries of Object.values(state)) {
            if (entries.length > 0) {
              list.push(entries[0]);
            }
          }
          setParticipants(list);
        })
        .on('broadcast', { event: 'draft:sync' }, ({ payload }) => {
          const syncPayload = payload as DraftSyncPayload;
          if (syncPayload.updatedByUserId !== actor.id) {
            callbacksRef.current.onRemoteDraftUpdate(syncPayload);
            setLastSyncedAt(syncPayload.updatedAt);
          }
        })
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'similarity_reports',
            filter: `submission_version_id=eq.${versionId}`,
          },
          (payload) => {
            const row = payload.new as Record<string, unknown> | undefined;
            if (row && submissionId) {
              callbacksRef.current.onSimilarityUpdated?.({
                submissionId,
                submissionVersionId: versionId,
                report: {
                  id: String(row.id),
                  submissionVersionId: String(row.submission_version_id),
                  status: row.status as SimilarityReport['status'],
                  overallScorePercent: Number(row.overall_score_percent ?? 0),
                  peerScorePercent: Number(row.peer_score_percent ?? 0),
                  publicRepoScorePercent: Number(row.public_repo_score_percent ?? 0),
                  filesAnalyzed: Number(row.files_analyzed ?? 0),
                  matchedSources: (row.matched_sources ?? []) as SimilarityReport['matchedSources'],
                  startedAt: row.started_at ? String(row.started_at) : null,
                  completedAt: row.completed_at ? String(row.completed_at) : null,
                },
              });
            }
          }
        )
        .subscribe(async (status) => {
          if (status === 'SUBSCRIBED') {
            setConnectionState('connected');
            await channel.track({
              userId: actor.id,
              fullName: actor.fullName,
              initials: actor.initials,
              activity: 'viewing',
              lastSeenAt: new Date().toISOString(),
              color,
            } satisfies CollaboratorPresence);
          } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR') {
            setConnectionState('offline');
          }
        });

      channelRef.current = channel;
      return () => {
        sb.removeChannel(channel);
        channelRef.current = null;
      };
    }

    // Path B: Real WebSocket Server on Port 3000 (Local Demo Sandbox Multi-Reviewer Realtime)
    if (!wsEnabled) {
      setParticipants([]);
      setConnectionState('connected');
      return;
    }

    let cancelled = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (cancelled) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws/review`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (cancelled) return;
        setConnectionState('connected');
        ws.send(
          JSON.stringify({
            type: 'room:join',
            roomId,
            versionId,
            userId: actor.id,
            fullName: actor.fullName,
            initials: actor.initials,
            activity: 'viewing',
          })
        );
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data));
          if (msg.type === 'presence:state' && msg.roomId === roomId) {
            setParticipants(msg.participants ?? []);
          } else if (msg.type === 'draft:sync' && msg.submissionVersionId === versionId) {
            if (msg.updatedByUserId !== actor.id) {
              callbacksRef.current.onRemoteDraftUpdate(msg as DraftSyncPayload);
            }
            setLastSyncedAt(msg.updatedAt);
          } else if (msg.type === 'version:created' && msg.submissionId === submissionId) {
            callbacksRef.current.onNewVersionArrived?.({
              submissionId: msg.submissionId,
              versionNumber: msg.versionNumber,
              versionId: msg.versionId,
            });
          } else if (msg.type === 'similarity:updated') {
            callbacksRef.current.onSimilarityUpdated?.({
              submissionId: msg.submissionId,
              submissionVersionId: msg.submissionVersionId,
              report: msg.report,
            });
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        if (cancelled) return;
        setConnectionState('offline');
        reconnectTimer = setTimeout(connect, 2500);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (wsRef.current) {
        const current = wsRef.current;
        wsRef.current = null;
        if (current.readyState === WebSocket.OPEN) {
          current.close();
        } else if (current.readyState === WebSocket.CONNECTING) {
          current.onopen = () => current.close();
          current.onmessage = null;
        }
      }
    };
  }, [mode, wsEnabled, actor?.id, actor?.fullName, actor?.initials, actor?.role, roomId, submissionId, versionId]);

  const setActivity = useCallback(
    (activity: 'viewing' | 'drafting') => {
      if (!actor || !roomId) return;
      if (mode === 'supabase' && channelRef.current) {
        const color =
          PRESENCE_PALETTE[
            Math.abs(actor.id.split('').reduce((a, c) => a + c.charCodeAt(0), 0)) % PRESENCE_PALETTE.length
          ];
        void channelRef.current.track({
          userId: actor.id,
          fullName: actor.fullName,
          initials: actor.initials,
          activity,
          lastSeenAt: new Date().toISOString(),
          color,
        });
      } else if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'presence:activity', activity }));
      }
    },
    [actor, mode, roomId]
  );

  const broadcastDraft = useCallback(
    (draftText: string) => {
      if (!actor || !versionId) return;
      const now = new Date().toISOString();
      setLastSyncedAt(now);
      if (mode === 'supabase' && channelRef.current) {
        void channelRef.current.send({
          type: 'broadcast',
          event: 'draft:sync',
          payload: {
            submissionVersionId: versionId,
            draftText,
            updatedByUserId: actor.id,
            updatedByName: actor.fullName,
            updatedAt: now,
          } satisfies DraftSyncPayload,
        });
      } else if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'draft:update',
            versionId,
            draftText,
          })
        );
      }
    },
    [actor, mode, versionId]
  );

  const otherCollaborators = participants.filter((p) => p.userId !== actor?.id);

  return {
    participants,
    otherCollaborators,
    connectionState,
    lastSyncedAt,
    setActivity,
    broadcastDraft,
  };
}
