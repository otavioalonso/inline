// Scanning a pairing QR code with the device's camera, inside Inline: an
// app installed on an iPhone keeps its own storage, apart from Safari's, so
// pairing must happen in the app, not in the camera app's browser.

/** Opens the camera; resolves to the first QR code's text, or null if cancelled. */
export async function scanQr(): Promise<string | null> {
  const { default: jsQR } = await import("jsqr");
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
  const overlay = document.createElement("div");
  overlay.className = "scan-overlay";
  const video = document.createElement("video");
  video.playsInline = true;
  video.muted = true;
  video.srcObject = stream;
  const frame = document.createElement("div");
  frame.className = "scan-frame";
  const hint = document.createElement("p");
  hint.textContent = "Point at the QR code in the Sync tab of your other device";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "Cancel";
  overlay.append(video, frame, hint, cancel);
  document.body.append(overlay);
  await video.play();

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  return new Promise((resolve) => {
    let done = false;
    const finish = (text: string | null) => {
      if (done) return;
      done = true;
      for (const t of stream.getTracks()) t.stop();
      overlay.remove();
      resolve(text);
    };
    cancel.addEventListener("click", () => finish(null));
    const tick = () => {
      if (done) return;
      if (video.readyState >= 2 && video.videoWidth) {
        // A smaller copy is plenty for a QR code, and quick to search.
        const scale = Math.min(1, 640 / video.videoWidth);
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" });
        if (code?.data) return finish(code.data);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/** Whether this browser can use a camera here (secure page, a camera API). */
export function canScan(): boolean {
  return isSecureContext && !!navigator.mediaDevices?.getUserMedia;
}
