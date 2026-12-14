import { PHASE_META, type Phase } from "../../core/types.ts";

const PHASES: Phase[] = ["orient", "explore", "map_deepen", "practice", "retain"];

interface PhaseBarProps {
  currentPhase: Phase;
  disabled?: boolean;
  onSelectPhase: (phase: Phase) => void;
}

export function PhaseBar({ currentPhase, disabled, onSelectPhase }: PhaseBarProps) {
  return (
    <nav className="phase-bar" aria-label="Fase Belajar">
      {PHASES.map((phase) => {
        const meta = PHASE_META[phase];
        const active = phase === currentPhase;
        return (
          <button
            key={phase}
            type="button"
            className={`phase-step ${active ? "active" : ""}`}
            disabled={disabled}
            onClick={() => onSelectPhase(phase)}
            aria-current={active ? "step" : undefined}
            title={meta.description}
          >
            <span className="phase-num">{meta.order}</span>
            <span>{meta.shortLabel}</span>
          </button>
        );
      })}
    </nav>
  );
}
