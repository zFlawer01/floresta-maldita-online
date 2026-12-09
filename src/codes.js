// Códigos de sala: 6 caracteres fáceis de ditar, sem 0/O nem 1/I.
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const CODE_LENGTH = 6

/** Código novo que não está em `taken`. `randomInt(min, max)` devolve min <= n < max. */
export function makeCode (randomInt, taken) {
  for (;;) {
    let code = ''
    for (let index = 0; index < CODE_LENGTH; index++) {
      code += CODE_ALPHABET[randomInt(0, CODE_ALPHABET.length)]
    }
    if (!taken.has(code)) return code
  }
}

/** Código digitado: maiúsculas, sem espaços nem hífens. Vazio se não for um código válido. */
export function normalizeCode (text) {
  if (typeof text !== 'string') return ''
  const code = text.toUpperCase().replace(/[\s-]/g, '')
  if (code.length !== CODE_LENGTH) return ''
  for (const letter of code) {
    if (!CODE_ALPHABET.includes(letter)) return ''
  }
  return code
}
