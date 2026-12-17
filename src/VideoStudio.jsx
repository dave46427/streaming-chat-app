import { useEffect, useRef, useState } from "react";
import { FFmpeg } from "@ffmpeg/ffmpeg";
import { fetchFile, toBlobURL } from "@ffmpeg/util";

export default function VideoStudio() {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const [active, setActive] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordedUrl, setRecordedUrl] = useState("");
  const [clipStart, setClipStart] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [clipEnd, setClipEnd] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);
  const recorderRef = useRef(null);
  const chunksRef = useRef([]);
  const recordingStartRef = useRef(0);
  const [highlights, setHighlights] = useState([]);
  const [locked, setLocked] = useState(false);
  const [position, setPosition] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("davabridge_camera_position")) || { x: 20, y: 100 };
    } catch {
      return { x: 20, y: 100 };
    }
  });

  useEffect(() => {
    return () => streamRef.current?.getTracks().forEach(track => track.stop());
  }, []);

  async function toggleCamera() {
    if (active) {
      streamRef.current?.getTracks().forEach(track => track.stop());
      streamRef.current = null;
      if (videoRef.current) videoRef.current.srcObject = null;
      setActive(false);
      setMicOn(false);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true
      });
      stream.getAudioTracks().forEach(t => t.enabled = false);
      setMicOn(false);
      streamRef.current = stream;
      if (videoRef.current) videoRef.current.srcObject = stream;
      setActive(true);
    } catch {
      alert("Camera unavailable or permission denied.");
    }
  }

  function startRecording() {
    if (!streamRef.current || !active || recording) return;
    if (!window.MediaRecorder) {
      alert("Recording is not supported in this browser.");
      return;
    }

    try {
      if (recordedUrl) URL.revokeObjectURL(recordedUrl);
      setRecordedUrl("");
      chunksRef.current = [];

      const recorder = new MediaRecorder(streamRef.current);
      recorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };

      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, {
          type: recorder.mimeType || "video/webm"
        });
        setRecordedUrl(URL.createObjectURL(blob));
        setRecording(false);
      };

      setHighlights([]);
      recordingStartRef.current = Date.now();
      recorder.start();
      setRecording(true);
    } catch {
      alert("Could not start recording.");
    }
  }

  function stopRecording() {
    if (recorderRef.current?.state === "recording") {
      recorderRef.current.stop();
    }
  }

  async function saveClip() {
    if (!recordedUrl || exporting || !Number.isFinite(clipStart) ||
        !Number.isFinite(clipEnd) || !Number.isFinite(videoDuration) ||
        clipStart < 0 || clipEnd <= clipStart || clipEnd > videoDuration) return;

    setExporting(true);
    const ffmpeg = new FFmpeg();
    let url = "";
    try {
      await ffmpeg.load({
        coreURL: await toBlobURL("/ffmpeg/ffmpeg-core.js", "text/javascript"),
        wasmURL: await toBlobURL("/ffmpeg/ffmpeg-core.wasm", "application/wasm")
      });
      await ffmpeg.writeFile("input.webm", await fetchFile(recordedUrl));
      const result = await ffmpeg.exec([
        "-ss", String(clipStart),
        "-i", "input.webm",
        "-t", String(clipEnd - clipStart),
        "-c", "copy",
        "clip.webm"
      ]);
      if (result !== 0) throw new Error("FFmpeg export failed");
      const data = await ffmpeg.readFile("clip.webm");
      url = URL.createObjectURL(new Blob([data], { type: "video/webm" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = "davabridge-clip.webm";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (error) {
      console.error("Clip export failed:", error);
      alert("Could not save clip. Please try again.");
    } finally {
      ffmpeg.terminate();
      if (url) setTimeout(() => URL.revokeObjectURL(url), 60000);
      setExporting(false);
    }
  }
  function startDrag(event) {
    if (locked || (event.pointerType === "mouse" && event.button !== 0)) return;
    if (event.target.closest("button")) return;

    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    const original = { ...position };
    const pointerId = event.pointerId;

    function move(e) {
      if (e.pointerId !== pointerId || !(e.buttons & 1) && e.pointerType === "mouse") return;
      setPosition({
        x: Math.max(0, Math.min(window.innerWidth - 100, original.x + e.clientX - startX)),
        y: Math.max(0, Math.min(window.innerHeight - 60, original.y + e.clientY - startY))
      });
    }

    function stop(e) {
      if (e.pointerId !== pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    }

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }
  return (
    <aside style={{
      position: "fixed", left: position.x, top: position.y,
      width: "min(340px, 90vw)", minWidth: 220,
      resize: "both", overflow: "auto",
      background: "#0f172a", color: "white",
      border: "2px solid #f97316", borderRadius: 14,
      padding: 12, zIndex: 1000, boxSizing: "border-box"
    }}>
      <div onPointerDown={startDrag}
        style={{ cursor: locked ? "default" : "move", touchAction: "none", padding: 8 }}>
        🎥 DavaBridge Video Studio
      </div>
      <video ref={videoRef} autoPlay muted playsInline
        style={{ width: "100%", aspectRatio: "16/9", background: "#000", borderRadius: 8 }} />
      <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
        <button type="button" style={{ background: "linear-gradient(180deg, #fb923c, #ea580c)", boxShadow: "inset 0 2px 2px rgba(255,255,255,.45), 0 5px 0 #9a3412, 0 9px 16px rgba(0,0,0,.4)", color: "white", border: 0, borderRadius: 10, padding: "12px 16px", fontWeight: 900, cursor: "pointer" }} onClick={toggleCamera}>
          {active ? "CAMERA OFF" : "CAMERA ON"}
        </button>
        <button type="button" disabled={!active} onClick={() => { const tracks = streamRef.current?.getAudioTracks() || []; const on = !micOn; tracks.forEach(t => t.enabled = on); setMicOn(on); }} style={{ background: "linear-gradient(180deg, #a78bfa, #7c3aed)", color: "white", border: 0, borderRadius: 10, padding: "12px 16px", fontWeight: 900, boxShadow: "inset 0 2px 2px rgba(255,255,255,.45), 0 5px 0 #4c1d95, 0 9px 16px rgba(0,0,0,.4)", cursor: "pointer" }}>{micOn ? "MIC ON" : "MIC OFF"}</button>
        <button type="button" style={{ background: "linear-gradient(180deg, #60a5fa, #2563eb)", boxShadow: "inset 0 2px 2px rgba(255,255,255,.45), 0 5px 0 #1e3a8a, 0 9px 16px rgba(0,0,0,.4)", color: "white", border: 0, borderRadius: 10, padding: "12px 16px", fontWeight: 900, cursor: "pointer" }} onClick={() => setLocked(!locked)}>
          {locked ? "UNLOCK" : "LOCK"}
        </button>
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
        <button type="button" disabled={!active || recording}
          style={{ background: "linear-gradient(180deg, #f87171, #dc2626)", boxShadow: "inset 0 2px 2px rgba(255,255,255,.45), 0 5px 0 #991b1b, 0 9px 16px rgba(0,0,0,.4)", color: "white", border: 0, borderRadius: 10, padding: "12px 16px", fontWeight: 900, cursor: "pointer" }} onClick={startRecording}>RECORD</button>
        <button type="button" disabled={!recording}
          style={{ background: "linear-gradient(180deg, #64748b, #334155)", boxShadow: "inset 0 2px 2px rgba(255,255,255,.45), 0 5px 0 #0f172a, 0 9px 16px rgba(0,0,0,.4)", color: "white", border: 0, borderRadius: 10, padding: "12px 16px", fontWeight: 900, cursor: "pointer" }} onClick={stopRecording}>STOP RECORDING</button>
      </div>
      {recordedUrl && (
        <div style={{ marginTop: 12 }}>
          <video data-davabridge-recording src={recordedUrl} onLoadedMetadata={e => { const d = e.currentTarget.duration; if (Number.isFinite(d)) { setVideoDuration(d); setClipStart(0); setClipEnd(d); } }} onTimeUpdate={e => { if (e.currentTarget.currentTime >= clipEnd && clipEnd > clipStart) e.currentTarget.pause(); }} controls
            style={{ width: "100%", borderRadius: 8 }} />
          <div style={{ display: "grid", gap: 8, marginTop: 12 }}><label>START TIME (seconds)<input type="number" min="0" max={videoDuration} step="0.1" value={clipStart} onChange={e => setClipStart(Number(e.target.value))} style={{ width: "100%" }} /></label><label>END TIME (seconds)<input type="number" min="0" max={videoDuration} step="0.1" value={clipEnd} onChange={e => setClipEnd(Number(e.target.value))} style={{ width: "100%" }} /></label><button type="button" disabled={!(clipEnd > clipStart && clipEnd <= videoDuration)} onClick={() => { const v = document.querySelector("[data-davabridge-recording]"); if (!v) return; v.currentTime = clipStart; v.play().catch(() => {}); }} style={{ padding: 12, borderRadius: 10, background: "#ea580c", color: "white", fontWeight: 900 }}>PREVIEW CLIP</button></div>
          <button type="button" onClick={saveClip}
            disabled={exporting || !(clipEnd > clipStart && clipStart >= 0 && clipEnd <= videoDuration)}
            style={{ padding: 12, borderRadius: 10, background: "#16a34a", color: "white", fontWeight: 900 }}>
            {exporting ? "EXPORTING..." : "SAVE CLIP"}
          </button>          <a href={recordedUrl} download="davabridge-recording.webm"
            style={{ display: "block", color: "#fdba74", marginTop: 8 }}>
            SAVE VIDEO
          </a>
        </div>
      )}
      <button type="button" disabled={!recording}
        onClick={() => {
          const seconds = Math.floor((Date.now() - recordingStartRef.current) / 1000);
          setHighlights(previous => [...previous, seconds]);
        }}
        style={{
          width: "100%",
          marginTop: 12,
          padding: "14px 18px",
          border: 0,
          borderRadius: 12,
          fontWeight: 900,
          color: "#422006",
          background: "linear-gradient(180deg, #fde68a, #f59e0b)",
          boxShadow: "inset 0 2px 2px rgba(255,255,255,.6), 0 5px 0 #92400e, 0 9px 16px rgba(0,0,0,.4)",
          cursor: recording ? "pointer" : "not-allowed",
          opacity: recording ? 1 : 0.5
        }}>
        MARK HIGHLIGHT
      </button>
      <div aria-live="polite" style={{ marginTop: 12 }}>
        {highlights.map((seconds, index) => (
          <div key={index}>
            Highlight {index + 1}: {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
          </div>
        ))}
      </div>
      <small>Local recording only. Not broadcasting.</small>
    </aside>
  );
}
