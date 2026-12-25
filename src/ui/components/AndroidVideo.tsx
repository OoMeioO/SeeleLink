/**
 * AndroidVideo — scrcpy 实时画面(WebCodecs 解码 + canvas 渲染 + 返控)
 *
 * 主进程把 H.264 的 config/data 包通过 IPC 送过来(ArrayBuffer, 不是 base64),
 * 这里用 VideoDecoder(annexb) 解码后画到 canvas。鼠标/触摸/滚轮/键盘
 * 直接转成 scrcpy 控制消息, 由主进程写进控制 socket。
 *
 * 坐标换算与原来的 <img> 一致: canvas 是 object-fit:contain, 点击时按
 * 实际内容区(去掉黑边)换算成设备像素。
 */
import React, { useEffect, useRef } from 'react';
import type { AndroidControlEvent, AndroidVideoEvent } from '../types';

interface AndroidVideoProps {
  deviceId: string;
  /** 主进程 start 返回的逻辑分辨率，作为 bootstrap 前的坐标换算兜底 */
  initialWidth?: number;
  initialHeight?: number;
  onSession?: (width: number, height: number) => void;
  onStats?: (stats: { fps: number; width: number; height: number }) => void;
  onError?: (message: string) => void;
  /** 第一帧真正画到 canvas 后触发(用于切换标签时的淡入) */
  onFirstFrame?: () => void;
}

const KEY_MAP: Record<string, number> = {
  ArrowUp: 19,
  ArrowDown: 20,
  ArrowLeft: 21,
  ArrowRight: 22,
  Enter: 66,
  Escape: 4,
  Backspace: 67,
  Tab: 61,
  ' ': 62,
  Home: 3,
  End: 123,
  PageUp: 92,
  PageDown: 93,
  Delete: 112,
  Insert: 124,
  MediaPlayPause: 85,
  MediaTrackNext: 87,
  MediaTrackPrevious: 88,
  MediaStop: 86,
  AudioVolumeUp: 24,
  AudioVolumeDown: 25,
  AudioVolumeMute: 164,
  Power: 26,
  F1: 131, F2: 132, F3: 133, F4: 134, F5: 135, F6: 136,
  F7: 137, F8: 138, F9: 139, F10: 140, F11: 141, F12: 142,
};

function keycodeForChar(key: string): number | null {
  if (key.length !== 1) return null;
  const c = key.toUpperCase();
  if (c >= 'A' && c <= 'Z') return 29 + (c.charCodeAt(0) - 65);
  if (c >= '0' && c <= '9') return 7 + (c.charCodeAt(0) - 48);
  return null;
}

function metaStateFor(e: React.KeyboardEvent): number {
  let m = 0;
  if (e.shiftKey) m |= 0x01;
  if (e.altKey) m |= 0x02;
  if (e.ctrlKey) m |= 0x1000;
  if (e.metaKey) m |= 0x10000;
  return m;
}

function mouseButton(button: number): number {
  if (button === 1) return 4; // middle
  if (button === 2) return 2; // right
  return 1; // left
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

export const AndroidVideo: React.FC<AndroidVideoProps> = ({ deviceId, initialWidth, initialHeight, onSession, onStats, onError, onFirstFrame }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const decoderRef = useRef<VideoDecoder | null>(null);
  const codecRef = useRef<string | null>(null);
  const configRef = useRef<Uint8Array | null>(null);
  const needKeyframeRef = useRef(true);
  const gotKeyframeRef = useRef(false);
  const firstFrameRef = useRef(false);
  const sizeRef = useRef({
    width: Number(initialWidth) > 0 ? Number(initialWidth) : 0,
    height: Number(initialHeight) > 0 ? Number(initialHeight) : 0,
  });
  const framesRef = useRef(0);
  const droppedRef = useRef(0);
  const decodeErrorTimesRef = useRef<number[]>([]);
  // 渲染解耦: 解码输出只保留最新一帧, 由 rAF 绘制(丢的是过期的「显示帧」,
  // 不丢编码 delta 帧 —— 丢 delta 会破坏 H.264 参考链, 1080p 会直接停流)。
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const pendingFrameRef = useRef<VideoFrame | null>(null);
  const drawRafRef = useRef<number | null>(null);
  const debugRef = useRef({ received: 0, keyframes: 0, decoded: 0, presented: 0, droppedRender: 0, decodeErrors: 0, queueReset: 0, lastDrawMs: 0 });
  const scrollAccumRef = useRef({ x: 0, y: 0 });
  const pointersRef = useRef<Set<number>>(new Set());
  const pendingMoveRef = useRef<AndroidControlEvent | null>(null);
  const moveRafRef = useRef<number | null>(null);
  const cbRef = useRef({ onSession, onStats, onError, onFirstFrame });
  cbRef.current = { onSession, onStats, onError, onFirstFrame };

  // 父组件可能在挂载后才拿到 start 结果（切 tab/重连）：补齐坐标换算尺寸。
  useEffect(() => {
    if (initialWidth && initialHeight && !sizeRef.current.width) {
      sizeRef.current = { width: initialWidth, height: initialHeight };
    }
  }, [initialWidth, initialHeight]);

  const send = (event: AndroidControlEvent) => {
    window.electronAPI?.androidStreamControl?.(deviceId, event);
  };

  /** 客户端坐标 → 设备像素(去掉 contain 黑边) */
  const mapPoint = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    // canvas 背板尺寸按显示区域缩放(省 1080p 绘制开销), 控制坐标必须用流的逻辑分辨率。
    const w = sizeRef.current.width || canvas.width;
    const h = sizeRef.current.height || canvas.height;
    if (!w || !h) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const scale = Math.min(rect.width / w, rect.height / h);
    const dispW = w * scale;
    const dispH = h * scale;
    const offX = rect.left + (rect.width - dispW) / 2;
    const offY = rect.top + (rect.height - dispH) / 2;
    const x = (clientX - offX) / scale;
    const y = (clientY - offY) / scale;
    if (x < 0 || y < 0 || x > w || y > h) return null;
    return { x: Math.round(x), y: Math.round(y), width: w, height: h };
  };

  // ── 订阅视频事件 + 解码 ───────────────────────────────────────
  useEffect(() => {
    firstFrameRef.current = false;
    debugRef.current = { received: 0, keyframes: 0, decoded: 0, presented: 0, droppedRender: 0, decodeErrors: 0, queueReset: 0, lastDrawMs: 0 };
    ctxRef.current = null;
    if (typeof VideoDecoder === 'undefined') {
      cbRef.current.onError?.('当前环境不支持 WebCodecs, 无法实时投屏');
      return;
    }
    const api = window.electronAPI;
    if (!api?.onAndroidVideo) {
      cbRef.current.onError?.('投屏接口不可用');
      return;
    }
    let disposed = false;

    const destroyDecoder = () => {
      if (decoderRef.current) {
        try { decoderRef.current.close(); } catch (e) { /* ignore */ }
        decoderRef.current = null;
      }
      codecRef.current = null;
    };

    const closePendingFrame = () => {
      if (pendingFrameRef.current) {
        try { pendingFrameRef.current.close(); } catch (e) { /* ignore */ }
        pendingFrameRef.current = null;
      }
    };

    const drawLatest = () => {
      drawRafRef.current = null;
      const frame = pendingFrameRef.current;
      if (!frame) return;
      pendingFrameRef.current = null;
      const tDraw = performance.now();
      try {
        const canvas = canvasRef.current;
        if (canvas) {
          const fw = frame.displayWidth || sizeRef.current.width || 16;
          const fh = frame.displayHeight || sizeRef.current.height || 9;
          // 按实际显示区域 × DPR 计算背板尺寸(不超过流分辨率): 1080p 流在
          // 非全屏窗口里不必逐帧往 1920×1080 背板做整帧拷贝。
          const dpr = window.devicePixelRatio || 1;
          const cssW = canvas.clientWidth || fw;
          const cssH = canvas.clientHeight || fh;
          const scale = Math.min((cssW * dpr) / fw, (cssH * dpr) / fh, 1);
          const bw = Math.max(2, Math.round(fw * scale));
          const bh = Math.max(2, Math.round(fh * scale));
          if (canvas.width !== bw || canvas.height !== bh) {
            canvas.width = bw;
            canvas.height = bh;
            ctxRef.current = null;
          }
          let ctx = ctxRef.current;
          if (!ctx) {
            ctx = canvas.getContext('2d', { alpha: false });
            ctxRef.current = ctx;
          }
          if (ctx) ctx.drawImage(frame, 0, 0, bw, bh);
        }
        debugRef.current.presented += 1;
        if (!firstFrameRef.current) {
          firstFrameRef.current = true;
          cbRef.current.onFirstFrame?.();
        }
      } finally {
        debugRef.current.lastDrawMs = +(performance.now() - tDraw).toFixed(2);
        try { frame.close(); } catch (e) { /* ignore */ }
      }
    };

    const scheduleDraw = () => {
      if (disposed) return;
      if (drawRafRef.current != null) return;
      drawRafRef.current = requestAnimationFrame(drawLatest);
    };

    const ensureDecoder = (codec: string): VideoDecoder => {
      if (decoderRef.current && codecRef.current === codec) return decoderRef.current;
      if (decoderRef.current) destroyDecoder();
      const decoder = new VideoDecoder({
        output: (frame) => {
          if (disposed) { try { frame.close(); } catch (e) { /* ignore */ } return; }
          debugRef.current.decoded += 1;
          framesRef.current += 1;
          // 成功出帧即清零连续错误计数(切换分辨率/关键帧后恢复不应被旧错误拖累)
          if (decodeErrorTimesRef.current.length) decodeErrorTimesRef.current = [];
          const pending = pendingFrameRef.current;
          if (pending) {
            try { pending.close(); } catch (e) { /* ignore */ }
            pendingFrameRef.current = null;
            debugRef.current.droppedRender += 1;
          }
          pendingFrameRef.current = frame;
          scheduleDraw();
        },
        error: (e) => {
          // 解码器错误不立刻停流: 关闭后等下一个关键帧重建, 连续失败才上报。
          destroyDecoder();
          needKeyframeRef.current = true;
          debugRef.current.decodeErrors += 1;
          const now = Date.now();
          const times = [...decodeErrorTimesRef.current.filter(t => now - t < 5000), now];
          decodeErrorTimesRef.current = times;
          if (times.length >= 3) {
            cbRef.current.onError?.('解码失败: ' + e.message);
          }
        },
      });
      // TS 5.4 的 lib.dom 还没有 avc 字段, 运行时 Chromium 支持 annexb
      decoder.configure({ codec, avc: { format: 'annexb' }, optimizeForLatency: true } as any);
      decoderRef.current = decoder;
      codecRef.current = codec;
      return decoder;
    };

    const debugApi = () => ({
      ...debugRef.current,
      decodeQueueSize: decoderRef.current?.decodeQueueSize ?? null,
      canvasW: canvasRef.current?.width ?? 0,
      canvasH: canvasRef.current?.height ?? 0,
      streamW: sizeRef.current.width,
      streamH: sizeRef.current.height,
      dpr: window.devicePixelRatio || 1,
    });
    (window as any).__seelelinkAndroidVideoDebug = debugApi;

    const unsubscribe = api.onAndroidVideo(deviceId, (ev: AndroidVideoEvent) => {
      if (ev.type === 'session') {
        sizeRef.current = { width: ev.width, height: ev.height };
        cbRef.current.onSession?.(ev.width, ev.height);
        // 分辨率/流切换: 彻底重建解码器并等新流的 config + 关键帧
        // (只 reset 旧解码器时 720p→1080p 偶发解码错误停流)。
        destroyDecoder();
        closePendingFrame();
        configRef.current = null;
        needKeyframeRef.current = true;
        gotKeyframeRef.current = false;
        return;
      }

      if (ev.type === 'config') {
        const prevCfg = configRef.current;
        const changed = !prevCfg
          || prevCfg.length !== ev.data.length
          || prevCfg.some((b, i) => b !== ev.data[i]);
        configRef.current = ev.data;
        if (changed) {
          needKeyframeRef.current = true;
          gotKeyframeRef.current = false;
          if (decoderRef.current) destroyDecoder();
        }
        return;
      }

      if (ev.type === 'closed') {
        destroyDecoder();
        closePendingFrame();
        configRef.current = null;
        needKeyframeRef.current = true;
        gotKeyframeRef.current = false;
        return;
      }

      if (ev.type === 'data') {
        debugRef.current.received += 1;
        if (ev.keyframe) debugRef.current.keyframes += 1;
        if (needKeyframeRef.current && !ev.keyframe) return;
        let decoder: VideoDecoder;
        try {
          decoder = ensureDecoder(ev.codec || 'avc1.42E01E');
        } catch (e: any) {
          cbRef.current.onError?.('解码器初始化失败: ' + e.message);
          return;
        }
        let data = ev.data;
        if (ev.keyframe && configRef.current) {
          // SPS/PPS 和关键帧一起喂, 保证解码器拿到参数集。
          // configRef 保留不置空: 解码器重建/分辨率变化后还能再用。
          data = concatBytes(configRef.current, ev.data);
        }
        try {
          // 正常路径不丢任何编码帧(delta 帧丢失会破坏 H.264 参考链导致停流);
          // 仅当解码队列积压到极端值(>90 帧 ≈ 3s)时重建解码器等下一个关键帧。
          if (!ev.keyframe && decoder.decodeQueueSize > 90) {
            droppedRef.current += 1;
            debugRef.current.queueReset += 1;
            destroyDecoder();
            needKeyframeRef.current = true;
            return;
          }
          decoder.decode(new EncodedVideoChunk({
            type: ev.keyframe ? 'key' : 'delta',
            timestamp: ev.pts,
            data,
          }));
          if (ev.keyframe) {
            needKeyframeRef.current = false;
            gotKeyframeRef.current = true;
          }
        } catch (e) {
          destroyDecoder();
          needKeyframeRef.current = true;
        }
        return;
      }

      if (ev.type === 'error') {
        cbRef.current.onError?.(ev.error);
      }
    });

    // 晚订阅补发: 主进程缓存了最近一次 config + 关键帧, 直接喂给解码器,
    // 避免组件挂载晚于首帧时黑屏等下一个关键帧。
    (async () => {
      try {
        const boot = await api.androidStreamBootstrap?.(deviceId);
        if (!boot || !boot.ok) return;
        // 组件重挂载(如断连重连)后可能错过 session 事件, 用主进程 bootstrap 补齐逻辑分辨率,
        // 否则鼠标/触控坐标换算会拿显示背板尺寸当设备分辨率而偏移。
        if (boot.width && boot.height) {
          sizeRef.current = { width: boot.width, height: boot.height };
          cbRef.current.onSession?.(boot.width, boot.height);
        }
        // 静态起流时主进程可能已在渲染端挂载前收到过 SPS/PPS(config) 但还没有首帧:
        // 必须先缓存 config, 否则后续首个关键帧没有参数集, 解码器会静默不出帧。
        if (!configRef.current && boot.config) configRef.current = boot.config;
        if (!boot.keyframe || gotKeyframeRef.current) return;
        const decoder = ensureDecoder(boot.codec || 'avc1.42E01E');
        const config = configRef.current || boot.config || new Uint8Array(0);
        const data = config.length ? concatBytes(config, boot.keyframe.data) : boot.keyframe.data;
        debugRef.current.received += 1;
        debugRef.current.keyframes += 1;
        decoder.decode(new EncodedVideoChunk({ type: 'key', timestamp: boot.keyframe.pts, data }));
        needKeyframeRef.current = false;
        gotKeyframeRef.current = true;
      } catch (e) { /* ignore */ }
    })();

    const statsTimer = setInterval(() => {
      const fps = framesRef.current;
      framesRef.current = 0;
      cbRef.current.onStats?.({ fps, width: sizeRef.current.width, height: sizeRef.current.height });
    }, 1000);

    return () => {
      disposed = true;
      unsubscribe?.();
      clearInterval(statsTimer);
      if (moveRafRef.current != null) {
        cancelAnimationFrame(moveRafRef.current);
        moveRafRef.current = null;
      }
      if (drawRafRef.current != null) {
        cancelAnimationFrame(drawRafRef.current);
        drawRafRef.current = null;
      }
      pendingMoveRef.current = null;
      closePendingFrame();
      destroyDecoder();
      ctxRef.current = null;
      pointersRef.current.clear();
      if ((window as any).__seelelinkAndroidVideoDebug === debugApi) {
        try { delete (window as any).__seelelinkAndroidVideoDebug; } catch (e) { /* ignore */ }
      }
    };
  }, [deviceId]);

  // ── 滚轮(scrcpy 的 scroll 消息是整数, 这里累积小数) ─────────
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = mapPoint(e.clientX, e.clientY);
      if (!p) return;
      const unit = e.deltaMode === 1 ? 1 : e.deltaMode === 2 ? 10 : 100;
      scrollAccumRef.current.x += -e.deltaX / unit;
      scrollAccumRef.current.y += -e.deltaY / unit;
      const sx = Math.trunc(scrollAccumRef.current.x);
      const sy = Math.trunc(scrollAccumRef.current.y);
      if (!sx && !sy) return;
      scrollAccumRef.current.x -= sx;
      scrollAccumRef.current.y -= sy;
      send({
        type: 'scroll',
        x: p.x, y: p.y, width: p.width, height: p.height,
        scrollX: sx, scrollY: sy, buttons: 0,
      });
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [deviceId]);

  // ── 指针事件 ─────────────────────────────────────────────────
  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const p = mapPoint(e.clientX, e.clientY);
    if (!p) return;
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    e.currentTarget.focus();
    pointersRef.current.add(e.pointerId);
    const isMouse = e.pointerType === 'mouse';
    send({
      type: 'touch',
      action: 0,
      pointerId: isMouse ? -1 : e.pointerId,
      x: p.x, y: p.y, width: p.width, height: p.height,
      pressure: isMouse ? 1 : (e.pressure || 1),
      actionButton: isMouse ? mouseButton(e.button) : 1,
      buttons: isMouse ? e.buttons : 1,
    });
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    const p = mapPoint(e.clientX, e.clientY);
    if (!p) return;
    const isMouse = e.pointerType === 'mouse';
    // 合并到每帧最多发一次: 高频 pointermove 不淹没 IPC/控制 socket
    pendingMoveRef.current = {
      type: 'touch',
      action: 2,
      pointerId: isMouse ? -1 : e.pointerId,
      x: p.x, y: p.y, width: p.width, height: p.height,
      pressure: 1,
      actionButton: 0,
      buttons: isMouse ? e.buttons : 1,
    };
    if (moveRafRef.current == null) {
      moveRafRef.current = requestAnimationFrame(() => {
        moveRafRef.current = null;
        const msg = pendingMoveRef.current;
        pendingMoveRef.current = null;
        if (msg) send(msg);
      });
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.delete(e.pointerId);
    if (moveRafRef.current != null) {
      cancelAnimationFrame(moveRafRef.current);
      moveRafRef.current = null;
    }
    pendingMoveRef.current = null;
    const p = mapPoint(e.clientX, e.clientY);
    if (!p) return;
    const isMouse = e.pointerType === 'mouse';
    send({
      type: 'touch',
      action: 1,
      pointerId: isMouse ? -1 : e.pointerId,
      x: p.x, y: p.y, width: p.width, height: p.height,
      pressure: 0,
      actionButton: isMouse ? mouseButton(e.button) : 1,
      buttons: isMouse ? e.buttons : 0,
    });
  };

  // ── 键盘 ─────────────────────────────────────────────────────
  const onKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    const keycode = KEY_MAP[e.key] ?? keycodeForChar(e.key);
    if (keycode == null) return;
    e.preventDefault();
    send({ type: 'key', action: 0, keycode, repeat: e.repeat ? 1 : 0, metaState: metaStateFor(e) });
  };

  const onKeyUp = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    const keycode = KEY_MAP[e.key] ?? keycodeForChar(e.key);
    if (keycode == null) return;
    e.preventDefault();
    send({ type: 'key', action: 1, keycode, repeat: 0, metaState: metaStateFor(e) });
  };

  return (
    <canvas
      ref={canvasRef}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        width: '100%',
        height: '100%',
        objectFit: 'contain',
        display: 'block',
        minWidth: 0,
        minHeight: 0,
        cursor: 'crosshair',
        userSelect: 'none',
        touchAction: 'none',
        outline: 'none',
        background: '#000',
      }}
    />
  );
};

export default AndroidVideo;
