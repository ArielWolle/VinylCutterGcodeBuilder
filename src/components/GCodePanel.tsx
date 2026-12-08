import { useEffect, useRef, useState } from "react";
import { useDesignStore } from "../store/designStore";
import { useMachineStore } from "../store/machineStore";
import { useSerialStore } from "../store/serialStore";
import { useGcodeStore } from "../store/gcodeStore";
import { useUiStore } from "../store/uiStore";
import { estimateJobTimeSeconds, generateGcode } from "../lib/gcode";
import { StartJobConfirmModal } from "./StartJobConfirmModal";

const GCODE_LINE_HEIGHT = 16;

export function GCodePanel() {
  const frame = useDesignStore((s) => s.frame);
  const items = useDesignStore((s) => s.items);
  const ensureItemGeometry = useDesignStore((s) => s.ensureItemGeometry);
  const settings = useMachineStore((s) => s.settings);
  const connected = useSerialStore((s) => s.connected);
  const needsUnlock = useSerialStore((s) => s.needsUnlock);
  const reconnecting = useSerialStore((s) => s.reconnecting);
  const reconnectAttempt = useSerialStore((s) => s.reconnectAttempt);
  const sendCommand = useSerialStore((s) => s.sendCommand);
  const jobStatus = useSerialStore((s) => s.job.status);
  const jobCurrentLine = useSerialStore((s) => s.job.currentLine);
  const jobTotalLines = useSerialStore((s) => s.job.totalLines);
  const startJob = useSerialStore((s) => s.startJob);
  const pauseJob = useSerialStore((s) => s.pauseJob);
  const resumeJob = useSerialStore((s) => s.resumeJob);
  const stopJob = useSerialStore((s) => s.stopJob);

  const result = useGcodeStore((s) => s.result);
  const setResult = useGcodeStore((s) => s.setResult);
  const setMainView = useUiStore((s) => s.setMainView);
  const [waitForAck, setWaitForAck] = useState(true);
  const [preparing, setPreparing] = useState(false);
  const [showStartConfirm, setShowStartConfirm] = useState(false);
  const gcodeScrollRef = useRef<HTMLDivElement>(null);

  const canGenerate = items.some((i) => i.visible);
  const jobRunning = jobStatus === "running" || jobStatus === "paused" || jobStatus === "lost";

  // Auto-scroll the G-code preview to keep the currently-sending line in view, so if something
  // goes wrong (e.g. a lost connection) you can see exactly where it stopped and resume there.
  useEffect(() => {
    if (!jobRunning) return;
    const container = gcodeScrollRef.current;
    if (!container) return;
    const lineTop = jobCurrentLine * GCODE_LINE_HEIGHT;
    const target = lineTop - container.clientHeight / 2 + GCODE_LINE_HEIGHT / 2;
    container.scrollTo({ top: Math.max(target, 0), behavior: "smooth" });
  }, [jobCurrentLine, jobRunning]);

  const regenerate = async () => {
    setPreparing(true);
    try {
      // Cut/draw geometry is flattened in the background right after import (see
      // designStore.importSvgFile) so this normally resolves instantly; it only actually waits
      // if generate is clicked immediately after dropping in a very complex SVG.
      await Promise.all(items.filter((i) => i.visible).map((i) => ensureItemGeometry(i.id)));
      const freshItems = useDesignStore.getState().items;
      const res = generateGcode(freshItems, frame, settings);
      setResult(res);
      // Jump to the G-code toolpath view so the user immediately sees what was generated.
      setMainView("gcode");
    } finally {
      setPreparing(false);
    }
  };

  const download = () => {
    if (!result) return;
    const blob = new Blob([result.text], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "cut.gcode";
    a.click();
    URL.revokeObjectURL(url);
  };

  const sendToMachine = async () => {
    if (!result || needsUnlock) return;
    await startJob(result.lines, { waitForAck });
  };

  return (
    <div className="panel">
      <h3>G-code</h3>
      <button className="btn primary" onClick={regenerate} disabled={!canGenerate || preparing}>
        {preparing ? "Preparing geometry\u2026" : "Generate G-code"}
      </button>
      {!canGenerate && <p className="muted small">Import and place at least one visible SVG first.</p>}

      {result && (
        <>
          <div className="stat-row">
            <span>{result.pathCount} paths</span>
            <span>{result.lines.length} lines</span>
            <span>{result.estimatedLengthMm.toFixed(0)} mm cut</span>
            <span>~{Math.ceil(estimateJobTimeSeconds(result, settings) / 60)} min</span>
          </div>
          {result.warnings.map((w) => (
            <p key={w} className="warn small">
              {w}
            </p>
          ))}
          <div className="gcode-preview-wrap" ref={gcodeScrollRef}>
            {jobRunning && (
              <div className="gcode-current-line-highlight" style={{ top: 8 + jobCurrentLine * GCODE_LINE_HEIGHT }} />
            )}
            <pre className="gcode-preview-text">{result.text}</pre>
          </div>
          <div className="btn-row">
            <button className="btn" onClick={download}>
              Download .gcode
            </button>
          </div>

          <h3>Send to Machine</h3>
          <label className="checkbox-field">
            <input type="checkbox" checked={waitForAck} onChange={(e) => setWaitForAck(e.target.checked)} />
            <span>Wait for "ok" acknowledgement between lines</span>
          </label>
          {!jobRunning ? (
            connected && needsUnlock ? (
              <div className="unlock-banner">
                <span>Controller is locked/in an alarm state - unlock it before sending a job.</span>
                <div className="btn-row">
                  <button className="btn small" onClick={() => sendCommand("$X")}>
                    Unlock ($X)
                  </button>
                  <button className="btn small" onClick={() => sendCommand("$H")}>
                    Home ($H)
                  </button>
                </div>
              </div>
            ) : (
              <button className="btn primary" onClick={() => setShowStartConfirm(true)} disabled={!connected}>
                {connected ? "Send G-code over serial" : "Connect a serial device first"}
              </button>
            )
          ) : (
            <div className="job-controls">
              <div className="progress-bar">
                <div className="progress-bar-fill" style={{ width: `${jobTotalLines ? (jobCurrentLine / jobTotalLines) * 100 : 0}%` }} />
              </div>
              <span className="muted small">
                Line {jobCurrentLine + 1} / {jobTotalLines} &mdash; {jobStatus}
                {jobStatus === "running" && " \u00B7 keeping this tab awake while sending"}
              </span>
              {jobStatus === "lost" && (
                <p className="muted small" style={{ color: "var(--danger)" }}>
                  {reconnecting
                    ? `Connection lost - reconnecting (attempt ${reconnectAttempt}/6)\u2026`
                    : "Connection lost. Reconnect the device in Serial Settings, then click Resume to continue from this line."}
                </p>
              )}
              <div className="btn-row">
                {jobStatus === "running" ? (
                  <button className="btn" onClick={pauseJob}>
                    Pause
                  </button>
                ) : (
                  <button className="btn" onClick={resumeJob} disabled={jobStatus === "lost" && (!connected || reconnecting)}>
                    Resume
                  </button>
                )}
                <button className="btn danger" onClick={stopJob}>
                  Stop
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {showStartConfirm && (
        <StartJobConfirmModal
          onCancel={() => setShowStartConfirm(false)}
          onConfirm={() => {
            setShowStartConfirm(false);
            void sendToMachine();
          }}
        />
      )}
    </div>
  );
}
