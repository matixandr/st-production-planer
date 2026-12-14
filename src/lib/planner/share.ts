import { emptyPlan, type Plan } from './plan'

// A plan fits in a link: its JSON, base64url-encoded, goes after "#p=".

export function encodePlan(plan: Plan): string {
  const bytes = new TextEncoder().encode(JSON.stringify(plan))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function decodePlan(text: string): Plan | null {
  try {
    const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'))
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes))
    if (!parsed || typeof parsed !== 'object') return null
    const plan = parsed as Partial<Plan>
    if (!Array.isArray(plan.targets) || typeof plan.makes !== 'object' || plan.makes === null) return null
    return { ...emptyPlan(), ...plan }
  } catch {
    return null
  }
}
