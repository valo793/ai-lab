/** Converte "HH:MM" em minutos desde a meia-noite. */
export function minutos(texto) {
  const [h, m] = texto.split(':').map(Number)
  return h * 60 + m
}

/** Converte minutos desde a meia-noite em "HH:MM". */
export function texto(total) {
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}
