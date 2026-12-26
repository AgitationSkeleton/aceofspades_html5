// Pairing codes on screen and through the camera (LAN games without the relay, web/lan.js).
'use strict';

const PAIR = (() => {
  // a QR code, drawn crisp at the canvas's size (vendor/qrcode.js)
  function drawQR(canvas, text) {
    const qr = qrcode(0, 'L');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount(), quiet = 3;
    const css = canvas.clientWidth || 220;
    const cell = Math.max(2, Math.floor((css * (window.devicePixelRatio || 1)) / (n + quiet * 2)));
    canvas.width = canvas.height = cell * (n + quiet * 2);
    const g = canvas.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = '#000';
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) g.fillRect((x + quiet) * cell, (y + quiet) * cell, cell, cell);
  }

  let jsqrLoading = null;
  function loadJsQR() {
    if (window.jsQR) return Promise.resolve();
    jsqrLoading ||= new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'vendor/jsQR.js';
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load the code reader'));
      document.head.append(s);
    });
    return jsqrLoading;
  }

  // reads QR codes from the camera into `video` until stopped; calls onCode(text) for each
  async function scan(video, onCode) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('No camera here: paste the code instead');
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    video.srcObject = stream;
    video.setAttribute('playsinline', '');
    video.muted = true;
    await video.play().catch(() => {});
    let detector = null;
    try {
      if ('BarcodeDetector' in window && (await BarcodeDetector.getSupportedFormats()).includes('qr_code')) detector = new BarcodeDetector({ formats: ['qr_code'] });
    } catch (e) { detector = null; }
    if (!detector) await loadJsQR();
    const canvas = document.createElement('canvas');
    const g = canvas.getContext('2d', { willReadFrequently: true });
    let stopped = false, last = '';
    const frame = async () => {
      if (stopped) return;
      if (video.readyState >= 2 && video.videoWidth) {
        let text = null;
        try {
          if (detector) text = (await detector.detect(video))[0]?.rawValue || null;
          else {
            const w = Math.min(640, video.videoWidth), h = Math.round(w * video.videoHeight / video.videoWidth);
            canvas.width = w; canvas.height = h;
            g.drawImage(video, 0, 0, w, h);
            text = window.jsQR(g.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' })?.data || null;
          }
        } catch (e) { text = null; }
        if (text && text !== last) { last = text; onCode(text); }
      }
      setTimeout(frame, 150);
    };
    frame();
    return () => {
      stopped = true;
      for (const t of stream.getTracks()) t.stop();
      video.srcObject = null;
    };
  }

  return { drawQR, scan };
})();
