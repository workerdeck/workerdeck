import { Component, createRef, type ReactNode, memo, type CSSProperties } from 'react'
import { fnv1a } from '@workerdeck/protocol'
import { foldDrawing, type FoldOptions, type FoldState } from '../../lib/fold.ts'
import { useMotionClock } from './motion-clock.ts'

export interface FoldAvatarProps extends FoldOptions {
  phase?: string
  paused?: boolean
}
export const FoldAvatar = memo(function FoldAvatar(props: FoldAvatarProps) {
  const { size, phase, paused } = props
  const { shape, base, light, mode, glyph } = foldDrawing(props)
  useMotionClock(!paused && mode !== 'closed' && mode !== 'failed')
  const style = {
    width: size,
    height: size,
    color: base,
    opacity: mode === 'closed' ? 0.55 : 1,
    '--fold-light': light,
    '--d': `${phase ? -(fnv1a(phase) % 7000) : 0}ms`,
  } as CSSProperties
  function stroke(i: number) {
    const [x, y, length, width, angle = 0] = glyph[i] ?? [0, 0, 0.1, 0.1]
    return (
      <span
        className="fold-stroke"
        style={{ opacity: glyph[i] ? 1 : 0, transform: `translate(${x * 3.125}%,${y * 3.125}%) rotate(${angle}deg)` }}
      >
        <span className="fold-beat" style={{ '--i': i } as CSSProperties}>
          <i style={{ transform: `scale(${width / 4},${length / 4})` }} />
        </span>
      </span>
    )
  }
  return (
    <span className="relative inline-block shrink-0" aria-hidden style={style}>
      <span className="wd-face wd-fold" data-mode={mode} data-large={size >= 128 ? '' : undefined} data-paused={paused ? '' : undefined}>
        <span className="fold-halo" />
        <span className="fold-pose">
          <span className="fold-breath">
            <span className="fold-glance">
              {['left', 'right'].map((side) => (
                <span key={side} className={`fold-${side}`}>
                  <span className="fold-ear">
                    <span className="fold-tip">
                      <svg viewBox="0 0 32 32" fill="currentColor">
                        <polygon points={shape.ear} />
                        <polygon points={shape.shade} fill="#101923" opacity=".32" />
                      </svg>
                    </span>
                  </span>
                </span>
              ))}
              <svg viewBox="0 0 32 32" fill="currentColor">
                {shape.antlers && <path d={shape.antlers} stroke="currentColor" strokeWidth="2" fill="none" />}
                <polygon points={shape.head} />
                <polygon points={shape.chin} fill={light} />
              </svg>
              <span style={{ transform: `translateY(${(shape.y - 18) * 3.125}%) scale(${shape.scale})`, transformOrigin: '50% 56.25%' }}>
                <Track mode={mode}>
                  <span className="fold-lids">
                    {stroke(0)}
                    {stroke(1)}
                  </span>
                  {stroke(2)}
                </Track>
              </span>
            </span>
          </span>
        </span>
      </span>
    </span>
  )
})

interface TrackProps {
  mode: FoldState
  children: ReactNode
}

class Track extends Component<TrackProps> {
  private readonly track = createRef<HTMLSpanElement>()

  getSnapshotBeforeUpdate(previous: TrackProps) {
    const track = this.track.current
    if (
      !track ||
      previous.mode === this.props.mode ||
      track.closest('[data-face-paused],[data-paused],[data-reduce-motion]') ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return null
    }
    return translation(track.parentElement!).multiply(translation(track))
  }

  componentDidUpdate(_previous: TrackProps, _state: unknown, before: DOMMatrixReadOnly | null) {
    const track = this.track.current
    if (!track || !before) {
      return
    }
    const settle = track.parentElement!
    const after = translation(track)
    const x = before.e - after.e
    const y = before.f - after.f
    for (const animation of settle.getAnimations()) {
      animation.cancel()
    }
    if (x || y) {
      settle.animate([{ transform: `translate(${x}px,${y}px)` }, { transform: 'none' }], { duration: 320, easing: 'ease-out' })
    }
  }

  render() {
    return (
      <span className="fold-settle">
        <span className="fold-track" ref={this.track}>
          {this.props.children}
        </span>
      </span>
    )
  }
}

function translation(node: Element) {
  const transform = getComputedStyle(node).transform
  return new DOMMatrixReadOnly(transform === 'none' ? undefined : transform)
}
