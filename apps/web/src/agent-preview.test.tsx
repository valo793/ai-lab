// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentPreview } from './agent-preview-scenarios'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it.each([
  ['inicio', 'Escolher pasta'],
  ['autorizacao', 'Aplicar esta mudança?'],
  ['comando', 'Rodar este comando no seu PC?'],
  ['final', 'node --test passou'],
  ['erro', 'O modelo simulado ficou indisponível.'],
])('abre diretamente a prévia em %s', async (scenario, label) => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  render(<AgentPreview scenario={scenario} />)
  expect(await screen.findByText((_, element) => element?.textContent === label, { selector: 'button, strong, p' })).toBeInTheDocument()
  expect(screen.getByText('Simulado')).toBeInTheDocument()
  if (scenario === 'final') {
    expect(screen.getByRole('button', { name: 'Desfazer' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Permitir' })).not.toBeInTheDocument()
  }
})
