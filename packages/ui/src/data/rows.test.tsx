import '@testing-library/jest-dom/vitest'
import { act, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { Rows } from './Rows'

it('uma tabela longa começa curta, cresce ao chegar perto do fim e recomeça com outros dados', () => {
  let near!: (entries: { isIntersecting: boolean }[]) => void
  vi.stubGlobal('IntersectionObserver', class { constructor(callback: typeof near) { near = callback } observe() {} disconnect() {} })
  const fields = [{ nome: 'n', tipo: 'INTEGER' }]
  const numbers = (from: number) => Array.from({ length: 250 }, (_, at) => [from + at])
  const rows = numbers(0), size = () => screen.getAllByRole('cell').length
  const { rerender } = render(<Rows fields={fields} rows={rows} />)
  expect(size()).toBe(100)
  expect(screen.getByRole('table')).toHaveAttribute('aria-rowcount', '251')
  act(() => near([{ isIntersecting: false }]))
  expect(size()).toBe(100)
  act(() => near([{ isIntersecting: true }]))
  act(() => near([{ isIntersecting: true }]))
  expect(size()).toBe(250)
  rerender(<Rows fields={fields} rows={numbers(1000)} />)
  expect(size()).toBe(100)
})
