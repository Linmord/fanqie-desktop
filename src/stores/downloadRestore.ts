import type { AudioDownloadJob } from './audioDownloads';
import type { DramaDownloadJob } from './dramaDownloads';
import { useAudioDownloads } from './audioDownloads';
import { useDramaDownloads } from './dramaDownloads';
import { readAppState } from '@/services/appState';

function asJobs<T>(value: unknown): Record<string, T> {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(
      (entry): entry is [string, T] => !!entry[1] && typeof entry[1] === 'object',
    ),
  );
}

export function restoreDownloadJobs() {
  const state = readAppState();
  const dramaJobs = asJobs<DramaDownloadJob>(state.dramaDownloadJobs);
  const audioJobs = asJobs<AudioDownloadJob>(state.audioDownloadJobs);
  const resumeDrama: string[] = [];
  const resumeAudio: string[] = [];

  for (const [key, job] of Object.entries(dramaJobs)) {
    if (job.state === 'queued' || job.state === 'downloading') {
      dramaJobs[key] = {
        ...job,
        state: 'paused',
        message: '重启后已恢复，正在继续下载',
        percent: 0,
      };
      resumeDrama.push(key);
    }
  }
  for (const [key, job] of Object.entries(audioJobs)) {
    if (job.state === 'queued' || job.state === 'downloading') {
      audioJobs[key] = {
        ...job,
        state: 'paused',
        message: '重启后已恢复，正在继续下载',
        current: '',
        percent: 0,
      };
      resumeAudio.push(key);
    }
  }

  if (Object.keys(dramaJobs).length) {
    useDramaDownloads.setState({
      jobs: { ...useDramaDownloads.getState().jobs, ...dramaJobs },
      attention: Date.now(),
    });
  }

  if (Object.keys(audioJobs).length) {
    useAudioDownloads.setState({
      jobs: { ...useAudioDownloads.getState().jobs, ...audioJobs },
      attention: Date.now(),
    });
  }
  resumeDrama.forEach((key) => useDramaDownloads.getState().resume(key));
  resumeAudio.forEach((key) => useAudioDownloads.getState().resume(key));
}
