import type { ReactNode } from "react";

/**
 * Page-level layout with the three product areas (constitution Principle IX): configuration, execution and
 * monitoring. Pages fill only the areas they need; empty areas are not rendered.
 */
export function PageLayout({
  title,
  description,
  actions,
  config,
  execution,
  monitoring,
  children,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  config?: ReactNode;
  execution?: ReactNode;
  monitoring?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="mx-auto w-full max-w-[var(--nx-content-max)] px-4 py-6 md:px-8">
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[length:var(--nx-text-3xl)] leading-[var(--nx-leading-tight)]" tabIndex={-1} id="page-title">
            {title}
          </h1>
          {description ? <p className="mt-1 max-w-prose text-[var(--nx-ink-2)]">{description}</p> : null}
        </div>
        {actions ? <div className="flex gap-2">{actions}</div> : null}
      </header>
      {config ? (
        <section aria-label="Configuration" data-area="config" className="mb-6">
          {config}
        </section>
      ) : null}
      {execution ? (
        <section aria-label="Execution" data-area="execution" className="mb-6">
          {execution}
        </section>
      ) : null}
      {monitoring ? (
        <section aria-label="Monitoring" data-area="monitoring" className="mb-6">
          {monitoring}
        </section>
      ) : null}
      {children}
    </div>
  );
}
