import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { Markdown } from './Markdown'

afterEach(cleanup)

it('ignora HTML cru, destinos executáveis e imagens remotas', () => {
  const { container } = render(<Markdown>{[
    '**Resposta**', '<iframe src="https://example.com"></iframe>',
    '[comando](javascript:evil)', '![externa](https://example.com/a.png)',
  ].join('\n\n')}</Markdown>)
  expect(screen.getByText('Resposta').tagName).toBe('STRONG')
  expect(screen.getByText('comando')).toHaveAttribute('href', '')
  expect(container.querySelector('iframe, img')).toBeNull()
  expect(container.innerHTML).not.toContain('javascript:')
})
