interface BrandMarkProps {
  className?: string
  small?: boolean
}

export function BrandMark({ className, small }: BrandMarkProps) {
  const tip = small ? '0 0' : '1 2'
  const ear = (
    <>
      <path d={`M${tip} 14 10 5 16Z`} />
      <path d={`M${tip} 10 11 5 16Z`} fill="#101923" opacity="0.32" />
    </>
  )
  return (
    <svg viewBox="0 0 32 32" fill="#43b599" aria-hidden="true" className={className}>
      {ear}
      <g transform="translate(32) scale(-1 1)">{ear}</g>
      <path d="M0 20 6 10 16 7 26 10 32 20 16 32Z" />
      <path d={small ? 'M2 21.5 16 25 30 21.5 16 32Z' : 'M4 23 16 27 28 23 16 32Z'} fill="#c3e7de" />
    </svg>
  )
}
