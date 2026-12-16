import * as SQLite from 'expo-sqlite';

const db = SQLite.openDatabaseSync('rep.db');

db.execSync(`CREATE TABLE IF NOT EXISTS rounds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT NOT NULL,
  goal_met INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);

export function saveRound(ref: string, goalMet: boolean) {
  db.runSync('INSERT INTO rounds (ref, goal_met) VALUES (?, ?)', ref, goalMet ? 1 : 0);
}

export type Progress = { met: Record<string, number>; total: Record<string, number> };

export function loadProgress(): Progress {
  const rows = db.getAllSync<{ ref: string; met: number; total: number }>('SELECT ref, SUM(goal_met) AS met, COUNT(*) AS total FROM rounds GROUP BY ref');
  return {
    met: Object.fromEntries(rows.map((r) => [r.ref, r.met])),
    total: Object.fromEntries(rows.map((r) => [r.ref, r.total])),
  };
}

// Speech training keeps loudness numbers only, never audio.
db.execSync(`CREATE TABLE IF NOT EXISTS speech_takes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  loudness REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);

export function saveSpeech(kind: 'baseline' | 'checkup', loudness: number) {
  db.runSync('INSERT INTO speech_takes (kind, loudness) VALUES (?, ?)', kind, loudness);
}

export function loadSpeech(): { baseline: number | null; checkupDaysAgo: number | null } {
  const base = db.getFirstSync<{ loudness: number }>("SELECT loudness FROM speech_takes WHERE kind = 'baseline' ORDER BY id DESC LIMIT 1");
  const last = db.getFirstSync<{ days: number | null }>("SELECT CAST(julianday(date('now', 'localtime')) - julianday(date(MAX(created_at), 'localtime')) AS INTEGER) AS days FROM speech_takes WHERE kind = 'checkup'");
  return { baseline: base?.loudness ?? null, checkupDaysAgo: last?.days ?? null };
}
