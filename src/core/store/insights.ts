import { db } from './db'
import type { LiveInsight, Meeting } from '../types'

export async function addInsight(insight: Omit<LiveInsight, 'id'>): Promise<number> {
  return db.liveInsights.add(insight)
}

export async function upsertInsightByRemoteId(insight: Omit<LiveInsight, 'id'>): Promise<LiveInsight> {
  if (insight.remoteId) {
    const existing = await db.liveInsights
      .where('meetingId')
      .equals(insight.meetingId)
      .filter(row => row.remoteId === insight.remoteId)
      .first()
    if (existing?.id !== undefined) {
      const merged: LiveInsight = { ...existing, ...insight, id: existing.id }
      await db.liveInsights.put(merged)
      return merged
    }
  }
  const id = await db.liveInsights.add(insight)
  return { ...insight, id }
}

export function getInsights(meetingId: string): Promise<LiveInsight[]> {
  return db.liveInsights
    .where('[meetingId+timestampSec]')
    .between([meetingId, -Infinity], [meetingId, Infinity])
    .toArray()
}

export async function getGroupInsights(parts: Meeting[]): Promise<LiveInsight[]> {
  const out: LiveInsight[] = []
  let offset = 0
  for (const p of parts) {
    const rows = await getInsights(p.id)
    for (const r of rows) {
      out.push({ ...r, timestampSec: r.timestampSec + offset })
    }
    offset += p.durationSec
  }
  return out.sort((a, b) => a.timestampSec - b.timestampSec)
}

export async function togglePinInsight(id: number, pinned: boolean): Promise<void> {
  await db.liveInsights.update(id, { pinned })
}

export async function dismissInsight(id: number, dismissed = true): Promise<void> {
  await db.liveInsights.update(id, { dismissed })
}

export async function deleteInsights(meetingId: string): Promise<void> {
  await db.liveInsights.where('meetingId').equals(meetingId).delete()
}
