import { useDataRefresh } from '../../hooks/useDataRefresh'
import type { MetricsData } from '../../types/metrics'
import { formatDateTime, formatFullDateTime } from '../../utils/formatters'

interface FooterProps {
  data: MetricsData
  onReload: () => Promise<MetricsData | null>
}

export function Footer({ data, onReload }: FooterProps) {
  const { phase, isRefreshing, statusLabel, detailMessage, runUrl, triggerRefresh } = useDataRefresh(
    data.generated_at,
    onReload,
  )

  const dotTone =
    phase === 'error'
      ? 'error'
      : isRefreshing
        ? 'busy'
        : 'fresh'

  return (
    <footer className="dashboard-footer">
      <div className="footer-left">
        <span className="footer-brand">OneVisa engineering pulse</span>
        <i className="footer-divider" aria-hidden="true">/</i>
        <div className="footer-freshness" aria-live="polite">
          <i className={`footer-freshness-dot is-${dotTone}`} aria-hidden="true" />
          <time dateTime={data.generated_at} title={`Data generated ${formatFullDateTime(data.generated_at)}`}>
            Data updated {formatDateTime(data.generated_at)}
          </time>
          <button
            type="button"
            className={`footer-refresh-button${isRefreshing ? ' is-refreshing' : ''}`}
            onClick={() => void triggerRefresh()}
            disabled={isRefreshing}
            aria-label={isRefreshing ? 'Refreshing engineering data' : 'Refresh engineering data'}
            title={detailMessage ?? 'Refresh engineering data'}
          >
            <svg
              className={`footer-refresh-icon${isRefreshing ? ' is-spinning' : ''}`}
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M13.2 8a5.2 5.2 0 1 1-1.35-3.5M13.2 2.8v2.5h-2.5"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          {statusLabel &&
            (runUrl ? (
              <a
                className={`footer-refresh-status is-${phase}`}
                href={runUrl}
                target="_blank"
                rel="noreferrer"
                title={detailMessage ?? statusLabel}
              >
                {statusLabel}
              </a>
            ) : (
              <span className={`footer-refresh-status is-${phase}`} title={detailMessage ?? statusLabel}>
                {statusLabel}
              </span>
            ))}
        </div>
      </div>
      <p>Canonical Git history unified across repository transfers and contributor aliases. Metrics are deduplicated by SHA.</p>
    </footer>
  )
}
