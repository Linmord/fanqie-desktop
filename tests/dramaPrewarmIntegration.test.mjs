import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { shouldShowDramaPrewarmBadge } from '../src/services/dramaPrewarm.ts';

const readSrc = (path) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const pageSrc = readSrc('../src/pages/Drama/index.tsx');
const mediaSrc = readSrc('../src/services/dramaMedia.ts');
const theaterCss = readSrc('../src/styles/drama-theater.css');

function sliceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `missing start marker: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, `missing end marker: ${endMarker}`);
  return source.slice(start, end);
}

test('已预载徽标只在「当前季紧邻下一集 + 精确匹配浏览器预热 URL + 非播放中」时显示', () => {
  const base = {
    episodeVideoId: 'vid-2',
    nextEpisode: { videoId: 'vid-2', index: 2, needUnlock: false },
    nextSource: '/drama-stream/vid-2?q=1080p&hevc=0',
    readySource: '/drama-stream/vid-2?q=1080p&hevc=0',
    browsingSeasonId: 'series-1',
    currentSeriesId: 'series-1',
    isPlayingEpisode: false,
  };
  assert.equal(shouldShowDramaPrewarmBadge(base), true);

  // 已下载/后端预热过但浏览器未拿到首帧：不能假标
  assert.equal(shouldShowDramaPrewarmBadge({ ...base, readySource: '' }), false);
  // 清晰度或 hevc 不同，预热 URL 不匹配
  assert.equal(shouldShowDramaPrewarmBadge({
    ...base,
    nextSource: '/drama-stream/vid-2?q=720p&hevc=0',
    readySource: '/drama-stream/vid-2?q=1080p&hevc=0',
  }), false);
  // 非紧邻下一集、正在播放的集、浏览其它季都不标
  assert.equal(shouldShowDramaPrewarmBadge({ ...base, episodeVideoId: 'vid-1' }), false);
  assert.equal(shouldShowDramaPrewarmBadge({ ...base, isPlayingEpisode: true }), false);
  assert.equal(shouldShowDramaPrewarmBadge({ ...base, browsingSeasonId: 'series-2' }), false);
  assert.equal(shouldShowDramaPrewarmBadge({ ...base, nextEpisode: null }), false);
  assert.equal(shouldShowDramaPrewarmBadge({ ...base, nextSource: '' }), false);
  assert.equal(shouldShowDramaPrewarmBadge({ ...base, currentSeriesId: '' }), false);
});

test('页面预热接线：先浏览器首帧预热、再服务端 dramaPlay；失败/切集/离开会清理', () => {
  const scheduleBlock = sliceBetween(pageSrc, 'const schedulePrewarm = useCallback(', '}, [data, effectiveQuality');
  assert.match(scheduleBlock, /resolveDramaPrewarmTarget\(\s*data,\s*seriesId,\s*effectiveQuality/);
  assert.match(scheduleBlock, /DRAMA_PREWARM_DELAY_MS/);
  assert.match(scheduleBlock, /dramaPrewarmKey\(target, nextPrewarmSource\)/);
  const prewarmCall = scheduleBlock.indexOf('mediaController.prewarm(nextPrewarmSource)');
  const serverCall = scheduleBlock.indexOf('api.dramaPlay(target.seriesId, target.videoId, target.quality)');
  assert.ok(prewarmCall >= 0 && serverCall > prewarmCall, 'browser prewarm should start before server warm RPC');
  assert.match(pageSrc, /onPrewarmReady: \(source\) => \{\s*setPrewarmReadySource\(source\);/);
  assert.match(pageSrc, /onPrewarmError: \(source\) => \{\s*setPrewarmReadySource\(\(current\) => \(current === source \? '' : current\)\);/);
  // 切集时先清旧徽标，不等重置 effect 异步跑
  assert.match(pageSrc, /setPrewarmReadySource\(''\);[\s\S]{0,200}setPrewarmReadySource\(''\)|setPreparing\(true\);[\s\S]{0,320}setPrewarmReadySource\(''\)/);
  // 离开页面清理调度器与已初始化的预载资源
  assert.match(pageSrc, /prewarmSchedulerRef\.current\?\.reset\(\);\s*mediaController\.clearPrewarm\(\);/);
  // 切集重置 effect 的 cleanup 只能 reset 调度器，不能把刚预热好的下一集播放器清掉
  const resetBlock = sliceBetween(pageSrc, '只清旧集的预热状态', '}, [data?.videoId, seriesId]);');
  assert.doesNotMatch(resetBlock, /clearPrewarm/);
  assert.doesNotMatch(resetBlock, /prewarmSchedulerRef\.current\?\.reset\(\);\s*setPrewarmReadySource/);
  assert.match(resetBlock, /return \(\) => \{\s*prewarmSchedulerRef\.current\?\.reset\(\);/);
});

test('已预载徽标与已下载/已缓存标识区分，并覆盖全屏/横屏宽抽屉样式', () => {
  assert.match(pageSrc, /shouldShowDramaPrewarmBadge\(\{/);
  assert.match(pageSrc, /className="drama-fs-ep-prewarm" aria-hidden="true">已预载</);
  assert.match(pageSrc, /prewarmed \? '，已预载' : ''/);
  assert.match(pageSrc, /已下载到应用数据目录\$\{prewarmed \? '，下一集已预载' : ''\}/);
  assert.match(pageSrc, /drama-fs-ep-num/);
  assert.match(theaterCss, /\.drama-page \.drama-fs-drawer \.drama-fs-ep\.prewarmed,\s*\.drama-page \.drama-inplayer-eps \.drama-fs-ep\.prewarmed/);
  const badgeRule = sliceBetween(theaterCss, '.drama-page .drama-fs-ep-prewarm {', '}');
  assert.match(badgeRule, /font-size: 10px/);
  assert.match(theaterCss, /flex-direction: column/);
  // 徽标是独立一行，不变更现有已下载小圆点选择器
  assert.doesNotMatch(pageSrc, /drama-fs-ep-cache[\s\S]{0,80}已预载/);
});

test('MediaController 接管预载播放器而不重启 HEAD/worker；失败/离开/切源释放资源', () => {
  const adoptBlock = sliceBetween(mediaSrc, 'private adoptPrewarm(token: number, job: DramaPrewarmJob)', 'setSlideDirection(direction:');
  assert.doesNotMatch(adoptBlock, /player\.load\(/);
  assert.doesNotMatch(adoptBlock, /reloadInPlace\(/);
  assert.match(adoptBlock, /player\.promoteFromPrewarm\(\)/);
  assert.match(adoptBlock, /this\.bindPlayerEvents\(player, token\)/);
  assert.match(adoptBlock, /this\.revealPlayer\(token, player\)/);
  assert.match(adoptBlock, /this\.markCanPlay\(\)/);
  // 接管与预热共用同一个 readyTask；未就绪时先等 readyState>=2 的 watcher 再 markCanPlay。
  assert.match(adoptBlock, /if \(!job\.ready\) \{\s*const readyTask = job\.readyTask;\s*if \(readyTask\) await readyTask;/);
  assert.ok(adoptBlock.indexOf('await readyTask') < adoptBlock.indexOf('this.markCanPlay()'));
  assert.doesNotMatch(adoptBlock, /if \(!job\.ready && job\.loadTask\)/);
  // 共用 watcher 取消/错误收尾不 pause、不改 muted/currentTime。
  const watchBlock = sliceBetween(mediaSrc, 'private watchPrewarmReady(', 'private takePrewarmForAdoption');
  assert.doesNotMatch(watchBlock, /video\.pause\(|video\.muted = false|video\.currentTime = 0/);
  assert.match(watchBlock, /if \(video\.readyState >= 2\)/);
  assert.match(mediaSrc, /private finishPrewarmVideo\(player: NativeVideoPlayer\)/);
  assert.match(mediaSrc, /private cancelAdoptedPrewarm\(\)/);
  assert.match(mediaSrc, /this\.cancelAdoptedPrewarm\(\);/);

  const loadBlock = sliceBetween(mediaSrc, 'load(): void {\n    if (this.externalVideo) return;', 'private reusablePlayer');
  assert.match(loadBlock, /const prewarm = pipPlayer \? null : this\.takePrewarmForAdoption\(\);/);
  assert.match(loadBlock, /if \(prewarm\) \{[\s\S]*this\.adoptPrewarm\(token, prewarm\);[\s\S]*return;/);
  // 接管分支必须在普通 openSource/reloadInPlace 之前返回
  assert.ok(loadBlock.indexOf('this.adoptPrewarm(token, prewarm)') < loadBlock.indexOf('this.openSource(token, this.source)'));

  const prewarmBlock = sliceBetween(mediaSrc, 'prewarm(source: string): boolean', 'setSlideDirection(direction:');
  assert.match(prewarmBlock, /new NativeVideoPlayer\(\(\) => undefined, \{ prewarm: true \}\)/);
  assert.match(prewarmBlock, /PREWARM_RETRY_DELAYS_MS\[job\.attempts - 1\]/);
  
  assert.match(prewarmBlock, /if \(this\.prewarmJob\) \{\s*if \(this\.prewarmJob\.source === target\) return true;/);

  const unloadBlock = sliceBetween(mediaSrc, '  unload() {', '\n  load(): void {');
  assert.match(unloadBlock, /this\.clearPrewarm\(\)/);
  const failBlock = sliceBetween(mediaSrc, 'private fail(token: number', 'private retire(');
  assert.match(failBlock, /this\.clearPrewarm\(\)/);
});

test('预趁热转码限制 CPU 并发、禁止整集重转码兜底，HEAD 与原始流保持相同 hevc 选择', () => {
  assert.match(mediaSrc, /private readonly threadScale: number/);
  assert.match(mediaSrc, /const cores = Math\.max\(1, Math\.floor\(corePlan\.effectiveCores \* this\.threadScale\)\);/);
  assert.match(mediaSrc, /const decodeThreads = Math\.max\(1, Math\.floor\(corePlan\.decode \* this\.threadScale\)\);/);
  assert.match(mediaSrc, /const encodeThreads = Math\.max\(1, Math\.floor\(corePlan\.encode \* this\.threadScale\)\);/);
  assert.match(mediaSrc, /this\.prewarmMode \? 0\.5 : 1/);
  assert.match(mediaSrc, /if \(this\.prewarmMode\) throw new Error\('stream prewarm unavailable'\)/);
  assert.match(mediaSrc, /if \(this\.prewarmMode\) throw err;/);
  // 视频 error 兜底同样不能在 prewarm 模式绕过限核整集转码
  const errorBlock = sliceBetween(mediaSrc, 'private async handleVideoError()', 'private revokeBlob(');
  assert.match(errorBlock, /if \(this\.prewarmMode\) \{\s*\/\/[^\n]*\n\s*this\.emit\('error'\);\s*return;/);
  assert.ok(errorBlock.indexOf('if (this.prewarmMode)') < errorBlock.indexOf('this.useTranscodedSource('));
  // 接管后退出预热限制模式；已启动的流会话保持启动预算，后续 seek/兜底才用全核
  assert.match(mediaSrc, /promoteFromPrewarm\(\): void \{\s*this\.prewarmMode = false;\s*\}/);
  assert.match(mediaSrc, /已经启动的 MseStreamSession 线程数在 worker 启动时已经固定/);
  // 探测与 worker 拉流必须带同一个 hevc 参数，避免 HEAD 选 HEVC、流又拉成别的档
  assert.doesNotMatch(mediaSrc, /searchParams\.delete\('hevc'\)/);
});
