import { LogoMark } from './LogoMark.tsx';

export function IntakeLoader({ label, markSize = 48 }: { label: string; markSize?: number }) {
  return (
    <div className="workspace-status" role="status">
      <span className="intake-loader__mark" aria-hidden="true">
        <LogoMark size={markSize} />
      </span>
      <span className="intake-loader__bar" aria-hidden="true">
        <i />
      </span>
      <p className="intake-loader__label">{label}</p>
    </div>
  );
}
