import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Chat } from './Chat'

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('mantém o rascunho em caso de erro, permite reenvio e preserva a resposta interrompida', async () => {
  const user = userEvent.setup()
  render(<Chat />)
  await user.click(screen.getByRole('button', { name: 'Serviço disponível' }))
  await user.click(screen.getByLabelText('Simular indisponibilidade'))
  const input = screen.getByRole('textbox', { name: 'Mensagem' })
  await user.type(input, 'Organize meus{Shift>}{Enter}{/Shift}próximos passos')
  expect(input).toHaveValue('Organize meus\npróximos passos')
  await user.click(input)
  await user.keyboard('{Enter}')
  expect(screen.getByRole('alert')).toHaveTextContent('Seu rascunho foi mantido.')
  expect(input).toHaveValue('Organize meus\npróximos passos')
  await user.click(screen.getByRole('button', { name: 'Serviço indisponível' }))
  await user.click(screen.getByLabelText('Simular indisponibilidade'))
  await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))
  await screen.findByText(/^Posso aju/)
  await user.click(screen.getByRole('button', { name: 'Interromper' }))
  expect(screen.getByText('Geração interrompida.')).toBeInTheDocument()
  expect(screen.getByText(/^Posso aju/)).toBeInTheDocument()
  expect(input).toHaveValue('')
  expect(screen.getByRole('heading', { name: 'Organize meus próximos passos' })).toBeInTheDocument()
})
