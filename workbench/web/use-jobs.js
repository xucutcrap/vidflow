import {useEffect, useRef, useState} from 'react';
import {poll, request} from './api';

function reuseUnchanged(previous, next) {
  return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}

function notify(job, seen) {
  if (job.productionMode === 'composition') return;
  const key = `${job.id}:${job.version}`;
  if (seen.has(key) || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  seen.add(key);
  try {
    new Notification('视频待审核', {body: job.draft?.title || job.sourceTitle || '打开视频制作台继续'});
  } catch { /* Some mobile browsers require a service worker for notifications. */ }
}

export function useJobs(storageKey, initialJobId) {
  const [jobId, setJobId] = useState(() =>
    initialJobId !== undefined ? initialJobId : localStorage.getItem(storageKey)
  );
  const [job, setJob] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [stageAverages, setStageAverages] = useState({});
  const [listState, setListState] = useState('loading');
  const [detailOffline, setDetailOffline] = useState(false);
  const seen = useRef(new Set());
  const prior = useRef(null);
  const activeJob = job?.id === jobId ? job : null;
  const running = ['running', 'queued'].includes(activeJob?.status);

  useEffect(() => poll(async signal => {
    const result = await request('/api/jobs?view=summary', null, signal);
    if (signal.aborted) return;
    setListState('ready');
    const items = result.jobs || [];
    setJobs(previous => JSON.stringify(previous) === JSON.stringify(items) ? previous : items);
    setStageAverages(previous => JSON.stringify(previous) === JSON.stringify(result.stageAverages || {}) ? previous : result.stageAverages || {});
    for (const item of items) {
      if (item.status !== 'review') continue;
      if (!prior.current) seen.current.add(`${item.id}:${item.version}`);
      else if (prior.current.get(item.id) !== 'review') notify(item, seen.current);
    }
    prior.current = new Map(items.map(item => [item.id, item.status]));
  }, 2500, () => setListState('offline')), []);

  useEffect(() => {
    setDetailOffline(false);
    if (!jobId) { setJob(null); return; }
    return poll(async signal => {
      const next = await request(`/api/jobs/${jobId}`, null, signal);
      if (signal.aborted) return;
      setDetailOffline(false);
      setJob(previous => {
        if (previous?.id !== next.id) return next;
        if (previous.version > next.version || JSON.stringify(previous) === JSON.stringify(next)) return previous;
        // Usage ticks must not restart alignment, seek the host video or reset playback.
        return {
          ...next,
          storyboardText: reuseUnchanged(previous.storyboardText, next.storyboardText),
          recording: reuseUnchanged(previous.recording, next.recording),
          timeline: reuseUnchanged(previous.timeline, next.timeline),
          keySample: reuseUnchanged(previous.keySample, next.keySample),
        };
      });
      if (next.status === 'review') notify(next, seen.current);
      return ['running', 'queued'].includes(next.status) ? 900 : 4000;
    }, 2500, error => {
      if (error.status !== 404) { setDetailOffline(true); return; }
      localStorage.removeItem(storageKey);
      setJobId(null);
      setJob(null);
    });
  }, [jobId, storageKey, running]);

  return {jobId, setJobId, setJob, jobs, setJobs, stageAverages,
    listState, offline: listState === 'offline' || detailOffline, activeJob};
}
