// Two interwoven sound waves, drawn only on resize.
export function draw(canvas) {
  const paint = () => {
    const scale = Math.min(devicePixelRatio, 3)
    const w = canvas.clientWidth,
      h = canvas.clientHeight
    if (!w || !h) return
    canvas.width = w * scale
    canvas.height = h * scale
    const c = canvas.getContext('2d')
    c.scale((w * scale) / 440, (h * scale) / 196)
    const grad = c.createLinearGradient(0, 0, 440, 0)
    for (const [x, color] of [
      [0, '#f0703200'],
      [0.16, '#ff7a42'],
      [0.33, '#ffb944'],
      [0.53, '#ffe199'],
      [0.7, '#ffa535'],
      [0.85, '#f26940'],
      [1, '#f0703200'],
    ])
      grad.addColorStop(x, color)
    c.strokeStyle = grad
    c.globalCompositeOperation = 'lighter'
    for (let layer = 0; layer < 2; layer++)
      for (let line = 0; line < 50; line++) {
        const p = line / 49
        c.beginPath()
        for (let i = 0; i <= 440; i++) {
          const t = i / 440
          const u = (t - 0.5) * 2
          const amp = Math.exp(-3.3 * u * u)
          const y =
            layer === 0
              ? Math.sin(15 * t - 4 * p + 2) *
                  (0.73 + 0.25 * Math.cos(9 * t - 2 * p)) +
                0.18 * Math.sin(29 * t + 2 * p)
              : 0.56 * Math.cos(t * 19 + p * 3.7 + 1.8) -
                0.18 * Math.sin(t * 31 - p * 3)
          c.lineTo(i, 98 + y * amp * (layer ? 87 : 96))
        }
        c.globalAlpha =
          (layer ? 0.18 : 0.32) * (0.35 + 0.65 * Math.abs(2 * p - 1))
        c.lineWidth = 0.83
        if (line === 49 || line === 0) {
          c.globalAlpha = 0.8
          c.lineWidth = 1
        }
        c.stroke()
      }
  }
  new ResizeObserver(paint).observe(canvas)
}
