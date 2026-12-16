import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, Pressable, Text, View } from 'react-native';
import { AudioManager, AudioRecorder } from 'react-native-audio-api';
import { loadSpeech, saveSpeech } from './db';
import { analyzeSpeech, hasKey } from './gemini';
import {
  CHECKUP_PROMPT, CHECKUP_SECONDS, exercises, Focus, level, LEVEL_LINE, measure, Measured, missedWords,
  paceWord, pickFocus, RATE, ROUND_SECONDS, tooManyFillers, volumeWord, Words, wordsPerMinute,
} from './speech';
import { Button, c, Card, Page, t } from './ui';

export type SpeechRoute =
  | { name: 'speech' }
  | { name: 'speechLevel'; then: SpeechRoute }
  | { name: 'checkup' }
  | { name: 'exercise'; id: Focus };
type Go = (s: SpeechRoute | { name: 'home' }) => void;

const WINDOW = RATE / 10;
type Take = { chunks: Float32Array[]; measured: Measured };

// One recording from Start to Done. Nothing is written to disk.
function useTake(maxSeconds: number, onDone: (take: Take) => void) {
  // Starting the microphone takes a moment, and nothing else may be tapped meanwhile.
  const [state, setState] = useState<'idle' | 'starting' | 'recording'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState({ seconds: 0, level: -100 });
  const s = useRef({ rec: null as AudioRecorder | null, chunks: [] as Float32Array[], levels: [] as number[], gone: false }).current;

  function release() {
    if (!s.rec) return;
    s.rec.clearOnAudioReady(); s.rec.stop(); s.rec = null;
    AudioManager.setAudioSessionActivity(false);
  }

  function finish() {
    if (!s.rec) return;
    release(); setState('idle');
    onDone({ chunks: s.chunks, measured: measure(s.levels) });
  }

  async function start() {
    if (state !== 'idle') return;
    setState('starting');
    try {
      setError(null);
      if ((await AudioManager.requestRecordingPermissions()) !== 'Granted') { setError('Microphone access is off. Allow it in Settings.'); return; }
      // The screen may have been left while iOS was asking.
      if (s.gone) return;
      // "measurement" asks iOS not to adjust the level, so loudness stays comparable.
      AudioManager.setSystemOptions({ ios: { category: 'playAndRecord', mode: 'measurement', options: ['defaultToSpeaker', 'allowBluetoothHFP'] } });
      await AudioManager.setAudioSessionActivity(true);
      // Left during activation: the screen's cleanup has already run and found no recorder.
      if (s.gone) { AudioManager.setAudioSessionActivity(false); return; }
      s.chunks = []; s.levels = []; setNow({ seconds: 0, level: -100 });
      const rec = new AudioRecorder({ iosVoiceProcessing: false, androidInputPreset: 'voiceRecognition' });
      s.rec = rec;
      rec.onError((e) => setError('Microphone error: ' + e.message));
      rec.onAudioReady({ sampleRate: RATE, bufferLength: WINDOW, channelCount: 1 }, ({ buffer }) => {
        const data = buffer.getChannelData(0).slice();
        s.chunks.push(data);
        for (let i = 0; i < data.length; i += WINDOW) s.levels.push(level(data.subarray(i, i + WINDOW)));
        setNow({ seconds: Math.floor(s.levels.length / 10), level: s.levels[s.levels.length - 1] });
        if (s.levels.length >= maxSeconds * 10) finish();
      });
      const r = await rec.start();
      if (s.gone) { release(); return; }
      if (r.status === 'error') { release(); setError('Microphone error: ' + r.message); return; }
      setState('recording');
    } catch (e) {
      release(); setError('Microphone error: ' + String(e instanceof Error ? e.message : e));
    } finally { setState((now) => (now === 'starting' ? 'idle' : now)); }
  }

  useEffect(() => {
    s.gone = false;
    return () => { s.gone = true; release(); };
    // The recorder lives and dies with the screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { recording: state === 'recording', starting: state === 'starting', error, ...now, start, finish };
}

// A marker on a track, with the good range shaded. Positions are 0 to 1.
function Meter({ value, from, to }: { value: number; from: number; to: number }) {
  const x = Math.max(0, Math.min(1, value));
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ height: 8, borderRadius: 4, backgroundColor: c.bg, marginVertical: 8 }}>
      <View style={{ position: 'absolute', left: `${from * 100}%`, width: `${(to - from) * 100}%`, height: 8, backgroundColor: c.ring }} />
      <View style={{ position: 'absolute', left: `${x * 99}%`, top: -3, width: 4, height: 14, borderRadius: 2, backgroundColor: c.accent }} />
    </View>
  );
}

// Volume is shown as the difference from the target, from 20 dB under to 12 dB over.
const VolumeMeter = ({ diff }: { diff: number }) => <Meter value={(diff + 20) / 32} from={16 / 32} to={26 / 32} />;
const PaceMeter = ({ wpm }: { wpm: number }) => <Meter value={(wpm - 60) / 180} from={50 / 180} to={110 / 180} />;

const Row = ({ name, value }: { name: string; value: string }) => (
  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
    <Text style={t.body}>{name}</Text>
    <Text style={[t.dim, { flexShrink: 1, textAlign: 'right' }]}>{value}</Text>
  </View>
);

const fillerText = (fillers: string[]) => (fillers.length ? `${fillers.length} · ${fillers.join(', ')}` : 'None');
const Sent = () => <Text style={[t.dim, { textAlign: 'center' }]}>Your recording is sent to Google to be written down. The app doesn’t keep it.</Text>;

export function SpeechHome({ go }: { go: Go }) {
  const [{ baseline, checkupDaysAgo }] = useState(loadSpeech);
  const open = (s: SpeechRoute) => go(baseline === null ? { name: 'speechLevel', then: s } : s);
  const days = checkupDaysAgo === null ? 'none yet' : checkupDaysAgo <= 0 ? 'last one today' : checkupDaysAgo === 1 ? 'last one yesterday' : `last one ${checkupDaysAgo} days ago`;

  return (
    <Page back={() => go({ name: 'home' })} actions={<Button label="Start check-up" disabled={!hasKey} onPress={() => open({ name: 'checkup' })} />}>
      <Text style={t.h} accessibilityRole="header">Speech training</Text>
      <Card outlined><Text style={t.body}>Speech check-up</Text><Text style={t.dim}>{CHECKUP_SECONDS} seconds · {days}</Text></Card>
      <Text style={t.dim}>Exercises</Text>
      {exercises.map((e) => (
        <Pressable key={e.id} accessibilityRole="button" onPress={() => open({ name: 'exercise', id: e.id })}>
          <Card><Row name={e.name} value={e.measure} /></Card>
        </Pressable>
      ))}
      {baseline !== null && (
        <Pressable accessibilityRole="button" onPress={() => go({ name: 'speechLevel', then: { name: 'speech' } })} hitSlop={8}>
          <Text style={[t.dim, { color: c.accent }]}>Set my table voice again</Text>
        </Pressable>
      )}
      <Text style={t.dim}>This is practice, not therapy. If speaking stays hard, a speech and language therapist can help.</Text>
    </Page>
  );
}

// The first reading: how loud you are when you mean to be heard.
export function LevelScreen({ then, go }: { then: SpeechRoute; go: Go }) {
  const [quiet, setQuiet] = useState(false);
  const take = useTake(ROUND_SECONDS, ({ measured }) => {
    if (measured.loudness === null) { setQuiet(true); return; }
    saveSpeech('baseline', measured.loudness);
    go(then);
  });

  return (
    <Page back={() => go({ name: 'speech' })} actions={
      <Button label={take.recording ? 'Done' : 'Start reading'} disabled={take.starting} onPress={take.recording ? take.finish : () => { setQuiet(false); take.start(); }} />
    }>
      <Text style={t.h} accessibilityRole="header">Set your table voice</Text>
      <Text style={t.body}>Read this so someone across a table would hear you easily. Hold the phone as you normally would.</Text>
      <Card outlined><Text style={t.body}>“{LEVEL_LINE}”</Text></Card>
      <Text style={t.dim}>Measured on your phone. Nothing is sent.</Text>
      <Text style={t.dim} accessibilityLiveRegion="polite">{take.error ?? (quiet ? 'We didn’t hear enough. Try again.' : take.recording ? 'Listening' : '')}</Text>
    </Page>
  );
}

type Report = { measured: Measured; diff: number; chunks: Float32Array[]; words: Words | 'loading' | 'failed' };

export function CheckUp({ go }: { go: Go }) {
  const [{ baseline }] = useState(loadSpeech);
  const [report, setReport] = useState<Report | 'quiet' | null>(null);

  function analyze(base: Omit<Report, 'words'>) {
    setReport({ ...base, words: 'loading' });
    analyzeSpeech(base.chunks)
      .then((words) => setReport({ ...base, words }))
      .catch(() => setReport({ ...base, words: 'failed' }));
  }

  const take = useTake(CHECKUP_SECONDS, ({ chunks, measured }) => {
    if (measured.loudness === null) { setReport('quiet'); return; }
    saveSpeech('checkup', measured.loudness);
    analyze({ chunks, measured, diff: measured.loudness - (baseline ?? measured.loudness) });
  });

  const back = () => go({ name: 'speech' });

  if (report === null || report === 'quiet') {
    return (
      <Page back={back} actions={<>
        <Sent />
        <Button label={take.recording ? 'Done' : 'Start talking'} disabled={take.starting} onPress={take.recording ? take.finish : () => { setReport(null); take.start(); }} />
      </>}>
        <Text style={t.dim}>0:{String(take.seconds).padStart(2, '0')} of 0:{CHECKUP_SECONDS}</Text>
        <Text style={t.h} accessibilityRole="header">{CHECKUP_PROMPT}</Text>
        <Text style={t.body}>Speak as you would to someone across a table.</Text>
        <Text style={t.dim} accessibilityLiveRegion="polite">{take.error ?? (report === 'quiet' ? 'We didn’t hear enough. Try again.' : take.recording ? 'Listening' : '')}</Text>
      </Page>
    );
  }

  const { measured, diff, words } = report;
  const ready = typeof words === 'object';
  const wpm = ready ? wordsPerMinute(words.words, measured.spoken) : 0;
  const focus = pickFocus(diff, measured, ready ? words : null);
  const picked = exercises.find((e) => e.id === focus);
  const pending = words === 'loading' ? 'Listening back…' : 'Couldn’t check';

  return (
    <Page back={back} actions={<>
      {picked && <Button label={`Practice: ${picked.name}`} onPress={() => go({ name: 'exercise', id: picked.id })} />}
      <Button label="Done" quiet onPress={back} />
    </>}>
      <Text style={t.h} accessibilityRole="header">How you sounded</Text>
      <Card><Row name="Volume" value={volumeWord(diff)} /><VolumeMeter diff={diff} /></Card>
      <Card><Row name="Pace" value={ready ? `${paceWord(wpm)} · ${wpm} words a minute` : pending} />{ready && <PaceMeter wpm={wpm} />}</Card>
      <Card><Row name="Long pauses" value={String(measured.longPauses)} /></Card>
      <Card><Row name="Filler words" value={ready ? fillerText(words.fillers) : pending} /></Card>
      {words === 'failed' && <Button label="Try again" quiet onPress={() => analyze(report)} />}
      {words !== 'loading' && <Text style={t.body}>{picked ? `Work on ${picked.measure.toLowerCase()} first.` : ready ? 'Nothing stands out. Pick any exercise to keep practicing.' : ''}</Text>}
    </Page>
  );
}

type Result = { title: string; detail: string } | 'loading' | null;

export function ExerciseScreen({ id, go }: { id: Focus; go: Go }) {
  const exercise = exercises.find((e) => e.id === id) ?? exercises[0];
  const [{ baseline }] = useState(loadSpeech);
  const [index, setIndex] = useState(0);
  const [result, setResult] = useState<Result>(null);
  const request = useRef(0); // a reply for a round that was left is ignored
  const round = exercise.rounds[index];
  const target = (baseline ?? -30) + (round.louder ?? 0);
  const local = id === 'volume';

  function judge(words: Words, measured: Measured): Result {
    if (id === 'clarity') {
      const missed = missedWords(round.say, words.transcript);
      return missed.length
        ? { title: 'Some words didn’t come through', detail: `Not caught: ${missed.join(', ')}` }
        : { title: 'Every word came through', detail: 'Keep that shape in the next one.' };
    }
    if (measured.spoken < 2) return { title: 'Too short to judge', detail: 'Say a little more.' };
    if (id === 'pace') {
      const wpm = wordsPerMinute(words.words, measured.spoken);
      return { title: paceWord(wpm), detail: `${wpm} words a minute. Aim for 110 to 170.` };
    }
    return { title: tooManyFillers(words.fillers.length, measured.spoken) ? 'Try a silent pause' : 'Nicely done', detail: `Filler words: ${fillerText(words.fillers)}` };
  }

  const take = useTake(ROUND_SECONDS, ({ chunks, measured }) => {
    if (measured.loudness === null) { setResult({ title: 'We didn’t hear enough', detail: 'Try again.' }); return; }
    if (local) {
      const diff = measured.loudness - target;
      setResult({ title: diff < -4 ? 'A bit quiet' : diff > 6 ? 'Louder than you need' : 'In the zone', detail: diff < -4 ? 'Breathe in first and send it further.' : 'That carries.' });
      return;
    }
    const mine = ++request.current;
    setResult('loading');
    analyzeSpeech(chunks)
      .then((words) => { if (mine === request.current) setResult(judge(words, measured)); })
      .catch(() => { if (mine === request.current) setResult({ title: 'Couldn’t check', detail: 'Check your connection and try again.' }); });
  });

  const record = () => { request.current++; setResult(null); take.start(); };
  const last = index === exercise.rounds.length - 1;
  const next = () => {
    if (last) { go({ name: 'speech' }); return; }
    request.current++; setResult(null); setIndex(index + 1);
  };
  const done = result !== null && result !== 'loading';
  const off = take.level - target;
  const live = local && take.recording ? (off < -4 ? 'Louder' : off > 6 ? 'Very loud' : 'In the zone') : null;

  // iOS has no live regions, so VoiceOver is told. Only a word that holds is spoken, or it would
  // cut itself off several times a second.
  useEffect(() => {
    if (Platform.OS !== 'ios' || !live) return;
    const id = setTimeout(() => AccessibilityInfo.announceForAccessibility(live), 500);
    return () => clearTimeout(id);
  }, [live]);

  return (
    <Page back={() => go({ name: 'speech' })} actions={<>
      {!local && !done && <Sent />}
      <Button label={take.recording ? 'Done' : done ? 'Try this one again' : 'Start'} quiet={done} disabled={take.starting || result === 'loading' || (!local && !hasKey)} onPress={take.recording ? take.finish : record} />
      {!take.recording && <Button disabled={take.starting} label={last ? 'Finish' : 'Next round'} quiet={!done} onPress={next} />}
    </>}>
      <Text style={t.dim}>{exercise.name} · Round {index + 1} of {exercise.rounds.length}</Text>
      <Text style={t.h} accessibilityRole="header">{round.ask}</Text>
      <Card outlined><Text style={t.body}>“{round.say}”</Text></Card>
      {local && (
        <Card>
          <VolumeMeter diff={take.recording ? take.level - target : -20} />
          <Text style={t.dim} accessibilityLiveRegion="polite">{live ?? 'The shaded part is your target.'}</Text>
        </Card>
      )}
      <Text style={t.dim} accessibilityLiveRegion="polite">{take.error ?? (take.recording ? 'Listening' : result === 'loading' ? 'Listening back…' : '')}</Text>
      {done && (
        <Card>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><Ionicons name="ear" size={20} color={c.accent} /><Text style={t.body}>{result.title}</Text></View>
          <Text style={t.dim}>{result.detail}</Text>
        </Card>
      )}
    </Page>
  );
}
