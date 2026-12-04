import {readFileSync} from 'node:fs';

export const permitsEntries = value => value?.pauseNewEntries === false;
export function localAllowsEntries(path = 'paper-control.json') {
  try { return permitsEntries(JSON.parse(readFileSync(path, 'utf8'))); }
  catch { return false; }
}

// In GitHub Actions, consult main immediately before simulated fills. No
// previously successful response is reused if the current check fails.
export async function checkPaperGate({local = localAllowsEntries, repository = process.env.GITHUB_REPOSITORY,
  requireRemote = process.env.GITHUB_ACTIONS === 'true', fetcher = fetch, clock = Date.now} = {}) {
  if (!local()) return {allows: false, reason: 'local_paper_pause'};
  if (!requireRemote) return {allows: true, reason: 'local_enabled'};
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')) return {allows: false, reason: 'paper_control_unverified'};
  const url = new URL('https://raw.githubusercontent.com/' + repository + '/refs/heads/main/paper-control.json');
  url.searchParams.set('fresh', String(clock()));
  try {
    const result = await fetcher(url, {method:'GET', cache:'no-store', redirect:'error',
      headers:{'Cache-Control':'no-cache'},signal:AbortSignal.timeout(4000)});
    if (!result.ok) return {allows:false,reason:'paper_control_unverified'};
    const value = await result.json();
    if (!local()) return {allows:false,reason:'local_paper_pause'};
    return permitsEntries(value) ? {allows:true,reason:'remote_enabled'} :
      {allows:false,reason:value?.pauseNewEntries===true?'remote_paper_pause':'paper_control_unverified'};
  } catch { return {allows:false,reason:'paper_control_unverified'}; }
}
