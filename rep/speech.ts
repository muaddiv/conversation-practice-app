// Speech training: the exercises, and everything that can be worked out without a screen or a phone.

export type Focus = 'volume' | 'pace' | 'fillers' | 'clarity';
type Round = { ask: string; say: string; louder?: number };
export type Exercise = { id: Focus; name: string; measure: string; rounds: Round[] };

export const exercises: Exercise[] = [
  { id: 'volume', name: 'Speak up', measure: 'Volume', rounds: [
    { ask: 'Say it at your table voice', say: 'Hi, I don’t think we’ve met. I’m here with the design team.', louder: 0 },
    { ask: 'A little louder', say: 'Sorry, could I add something before we move on?', louder: 3 },
    { ask: 'As if the room is noisy', say: 'It was good to meet you. I’m going to get a drink.', louder: 6 },
  ] },
  { id: 'pace', name: 'Slow down', measure: 'Pace', rounds: [
    { ask: 'Read it, and stop at each full stop', say: 'I moved here last spring. The first month was quiet. Then I joined a climbing gym. Now I know a few faces.' },
    { ask: 'Say it in your own words, slowly', say: 'What do you do on a normal weekday?' },
    { ask: 'Tell it as a short story', say: 'Something that went wrong recently, and how it ended.' },
  ] },
  { id: 'fillers', name: 'Pause, don’t “um”', measure: 'Fillers', rounds: [
    { ask: 'Pause silently before you answer', say: 'What did you have for breakfast, and was it any good?' },
    { ask: 'One breath of silence, then answer', say: 'What’s something you’ve changed your mind about?' },
    { ask: 'Swap every “um” for a pause', say: 'Explain your job or studies to someone new to them.' },
  ] },
  { id: 'clarity', name: 'Be clear', measure: 'Clarity', rounds: [
    { ask: 'Finish every word', say: 'Red lorry, yellow lorry, red lorry, yellow lorry.' },
    { ask: 'Keep the last words as loud as the first', say: 'I wasn’t sure I would enjoy it, but I’m really glad that I went.' },
    { ask: 'Open your mouth a little more than usual', say: 'Three thoughtful neighbors brought fresh bread on Thursday.' },
  ] },
];

export const RATE = 16000;
export const CHECKUP_SECONDS = 30;
export const ROUND_SECONDS = 20;
export const CHECKUP_PROMPT = 'Tell me about your last weekend';
export const LEVEL_LINE = 'Hello, it’s nice to meet you. How has your week been so far?';

// Loudness of one buffer in dB below full scale.
export function level(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return 10 * Math.log10(sum / (samples.length || 1) + 1e-10);
}

const at = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];

export type Measured = { loudness: number | null; spoken: number; longPauses: number };

// `levels` holds one reading per 100 ms.
export function measure(levels: number[]): Measured {
  const sorted = [...levels].sort((a, b) => a - b);
  // shortcut: a fixed rule on the room's quietest and loudest moments; steady loud noise counts as
  // speech. Move to a real voice detector if that happens on a phone.
  const threshold = sorted.length ? Math.max(-55, Math.min(at(sorted, 0.1) + 10, at(sorted, 0.95) - 12)) : 0;
  const voiced = levels.map((l) => l > threshold);
  const loud = sorted.filter((l) => l > threshold);
  const first = voiced.indexOf(true), last = voiced.lastIndexOf(true);
  let longPauses = 0, gap = 0, idle = 0;
  for (let i = first; first >= 0 && i <= last; i++) {
    if (!voiced[i]) { gap++; continue; }
    if (gap >= 20) { longPauses++; idle += gap; }
    gap = 0;
  }
  // Under a second of sound is a cough or a tap, not a reading.
  if (loud.length < 10) return { loudness: null, spoken: 0, longPauses: 0 };
  return { loudness: at(loud, 0.5), spoken: (last - first + 1 - idle) / 10, longPauses };
}

export const volumeWord = (diff: number) => (diff < -4 ? 'A bit quiet' : diff > 6 ? 'Strong' : 'Good');
export const paceWord = (wpm: number) => (wpm > 170 ? 'Fast' : wpm < 110 ? 'Slow' : 'Steady');

export type Words = { transcript: string; words: number; fillers: string[] };

export function wordsPerMinute(words: number, spoken: number) {
  return spoken > 0 ? Math.round((words * 60) / spoken) : 0;
}

const bare = (s: string) => s.toLowerCase().replace(/[^a-z\s]/g, '').split(/\s+/).filter(Boolean);

// Words of the line that the transcript does not contain, each counted once per time it was asked.
export function missedWords(line: string, transcript: string): string[] {
  const heard = bare(transcript);
  return bare(line).filter((w) => { const i = heard.indexOf(w); if (i < 0) return true; heard.splice(i, 1); return false; });
}

export const tooManyFillers = (fillers: number, spoken: number) => fillers >= 2 && fillers * 60 > spoken * 5;

// The one thing worth working on, or null when nothing stands out.
export function pickFocus(diff: number, m: Measured, w: Words | null): Focus | null {
  if (diff < -4) return 'volume';
  if (!w) return null;
  if (tooManyFillers(w.fillers.length, m.spoken)) return 'fillers';
  return paceWord(wordsPerMinute(w.words, m.spoken)) === 'Fast' ? 'pace' : null;
}

export function wavBase64(chunks: Float32Array[]): string {
  const samples = chunks.reduce((n, c) => n + c.length, 0);
  const view = new DataView(new ArrayBuffer(44 + samples * 2));
  const tag = (offset: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i)); };
  tag(0, 'RIFF'); view.setUint32(4, 36 + samples * 2, true); tag(8, 'WAVE');
  tag(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  tag(36, 'data'); view.setUint32(40, samples * 2, true);
  let offset = 44;
  for (const chunk of chunks) for (let i = 0; i < chunk.length; i++, offset += 2) view.setInt16(offset, Math.round(Math.max(-1, Math.min(1, chunk[i])) * 32767), true);
  const bytes = new Uint8Array(view.buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}

export const speechPrompt = `This is a recording of one person practicing speaking English.
Reply with JSON only: {"transcript": string, "fillers": string[]}
- transcript: word for word. Keep every um, uh, er and repeated word. Write only what you hear; never guess or complete a sentence. Empty if nobody speaks.
- fillers: each filler in the order said, for example "um", "uh", "you know", or "like" only when it adds nothing.`;

export function parseWords(j: Record<string, unknown>): Words {
  const { transcript, fillers } = j;
  if (typeof transcript !== 'string' || !Array.isArray(fillers)) throw new Error('Speech check returned an unexpected reply');
  return { transcript, words: transcript.split(/\s+/).filter(Boolean).length, fillers: fillers.filter((f): f is string => typeof f === 'string') };
}
