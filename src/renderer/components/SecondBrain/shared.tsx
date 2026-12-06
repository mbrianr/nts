import React, { useEffect, useRef, type ReactNode } from "react";
import type { SuggestionKind } from "../../second-brain/types";

export const KIND_LABEL: Record<SuggestionKind, string> = {
  link: "Link",
  tag: "Tag",
  folder: "Folder",
  cluster: "Concept folder",
  gap: "Gap",
  duplicate: "Duplicate",
  contradiction: "Contradiction",
  stale: "Outdated",
  synthesis: "Synthesis",
  summary: "Summary",
  code: "Code",
};

export function Panel({
  title,
  subtitle,
  actions,
  children,
  className = "",
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`sb-panel ${className}`}>
      <header className="sb-panel-head">
        <div>
          <h2>{title}</h2>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {actions && <div className="sb-panel-actions">{actions}</div>}
      </header>
      <div className="sb-panel-body">{children}</div>
    </section>
  );
}

export function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="sb-stat" title={hint}>
      <span className="sb-stat-value">{value}</span>
      <span className="sb-stat-label">{label}</span>
    </div>
  );
}

export function Meter({
  label,
  value,
  hint,
}: {
  label: string;
  value: number;
  hint: string;
}) {
  const percent = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <div className="sb-meter" title={hint}>
      <div className="sb-meter-head">
        <span>{label}</span>
        <span className="sb-meter-value">{percent}%</span>
      </div>
      <div className="sb-meter-track">
        <div className="sb-meter-fill" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: string }) {
  return <span className={`sb-badge sb-badge-${tone}`}>{children}</span>;
}

export function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div className="sb-empty">
      <div className="sb-empty-mark" aria-hidden="true">
        ◈
      </div>
      <h3>{title}</h3>
      <p>{body}</p>
      {action && <div className="sb-empty-action">{action}</div>}
    </div>
  );
}

export function Modal({
  open,
  title,
  subtitle,
  onClose,
  children,
  footer,
  wide = false,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  // Focus only when the dialog opens: doing it on every render would steal
  // focus from the textareas while the user edits a draft.
  useEffect(() => {
    if (open) panelRef.current?.focus();
  }, [open]);

  if (!open) return null;
  return (
    <div className="sb-modal-overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div
        className={`sb-modal${wide ? " sb-modal-wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        ref={panelRef}
      >
        <header className="sb-modal-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button type="button" className="sb-icon-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>
        <div className="sb-modal-body">{children}</div>
        {footer && <footer className="sb-modal-footer">{footer}</footer>}
      </div>
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  description,
  disabled = false,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}) {
  return (
    <label className={`sb-toggle-row${disabled ? " is-disabled" : ""}`}>
      <span>
        <span className="sb-toggle-label">{label}</span>
        {description && <span className="sb-toggle-desc">{description}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        className={`sb-switch${checked ? " is-on" : ""}`}
        onClick={() => !disabled && onChange(!checked)}
        disabled={disabled}
      >
        <span />
      </button>
    </label>
  );
}

function inline(text: string, keyPrefix: string): ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean);
  return parts.map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return <strong key={`${keyPrefix}-${index}`}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return <code key={`${keyPrefix}-${index}`}>{part.slice(1, -1)}</code>;
    }
    return <React.Fragment key={`${keyPrefix}-${index}`}>{part}</React.Fragment>;
  });
}

/** Small, safe Markdown renderer for generated drafts and briefs. */
export function MarkdownLite({ text, className = "" }: { text: string; className?: string }) {
  const lines = text.split(/\r?\n/);
  const nodes: ReactNode[] = [];
  let code: string[] | null = null;
  let list: string[] = [];
  let key = 0;

  const flushList = () => {
    if (!list.length) return;
    nodes.push(
      <ul key={`ul-${key++}`}>
        {list.map((item, index) => (
          <li key={index}>{inline(item, `li-${key}-${index}`)}</li>
        ))}
      </ul>,
    );
    list = [];
  };

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      if (code !== null) {
        nodes.push(
          <pre key={`pre-${key++}`}>
            <code>{code.join("\n")}</code>
          </pre>,
        );
        code = null;
      } else {
        flushList();
        code = [];
      }
      continue;
    }
    if (code !== null) {
      code.push(line);
      continue;
    }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      flushList();
      const level = Math.min(4, heading[1].length);
      const content = inline(heading[2], `h-${key}`);
      if (level === 1) nodes.push(<h1 key={`h-${key++}`}>{content}</h1>);
      else if (level === 2) nodes.push(<h2 key={`h-${key++}`}>{content}</h2>);
      else nodes.push(<h3 key={`h-${key++}`}>{content}</h3>);
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      list.push(line.replace(/^\s*[-*]\s+/, ""));
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      flushList();
      nodes.push(
        <blockquote key={`q-${key++}`}>{inline(line.replace(/^\s*>\s?/, ""), `q${key}`)}</blockquote>,
      );
      continue;
    }
    if (!line.trim()) {
      flushList();
      continue;
    }
    flushList();
    nodes.push(<p key={`p-${key++}`}>{inline(line, `p${key}`)}</p>);
  }
  flushList();
  if (code !== null) {
    nodes.push(
      <pre key={`pre-${key++}`}>
        <code>{code.join("\n")}</code>
      </pre>,
    );
  }

  return <div className={`sb-markdown ${className}`}>{nodes}</div>;
}

export function kindTone(kind: SuggestionKind): string {
  return `kind-${kind}`;
}
