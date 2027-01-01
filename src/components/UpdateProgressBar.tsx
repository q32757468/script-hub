import {
  updateProgressPercent,
  updateStageText,
  type UpdateProgress,
} from "../domain";

export function UpdateProgressBar({
  progress,
}: {
  progress: UpdateProgress | null;
}) {
  const percent = updateProgressPercent(progress);
  return (
    <div className="update-progress" aria-live="polite">
      <div className="update-progress-meta">
        <span>{updateStageText(progress)}</span>
        {percent !== null && <b>{percent}%</b>}
      </div>
      <div
        className="update-progress-track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
      >
        <div
          className={`update-progress-fill${percent === null ? " indeterminate" : ""}`}
          style={percent === null ? undefined : { width: `${percent}%` }}
        />
      </div>
    </div>
  );
}
