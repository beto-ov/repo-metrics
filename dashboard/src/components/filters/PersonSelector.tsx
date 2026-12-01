import { useMemo } from 'react'
import { useFilters } from '../../context/FilterContext'
import type { Person } from '../../types/metrics'
import { formatCompact } from '../../utils/formatters'
import { MultiSelect } from './MultiSelect'

interface Props {
  people: Person[]
  selected?: string[]
  onChange?: (values: string[]) => void
}

export function PersonSelector({ people, selected, onChange }: Props) {
  const { selectedPeople, setSelectedPeople } = useFilters()
  const options = useMemo(
    () => people.map(person => ({
      value: person.id,
      label: person.name,
      secondary: `${formatCompact(person.commits)} commits`,
      kind: person.kind,
    })),
    [people],
  )
  return (
    <MultiSelect
      label="People"
      allLabel="Everyone"
      options={options}
      selected={selected ?? selectedPeople}
      onChange={onChange ?? setSelectedPeople}
    />
  )
}
