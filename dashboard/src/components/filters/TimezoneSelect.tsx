import { formatZoneLabel, TIMEZONE_OPTIONS } from '../../utils/timezones'

export function TimezoneSelect({
  value,
  onChange,
  id,
}: {
  value: string
  onChange: (value: string) => void
  id: string
}) {
  return (
    <div className="timezone-select">
      <label htmlFor={id}>Clock</label>
      <select id={id} value={value} onChange={event => onChange(event.target.value)}>
        {TIMEZONE_OPTIONS.map(option => (
          <option key={option.id} value={option.id}>{formatZoneLabel(option)}</option>
        ))}
      </select>
    </div>
  )
}
