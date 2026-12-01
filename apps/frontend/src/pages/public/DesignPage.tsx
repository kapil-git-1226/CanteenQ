const swatches = [
  ['cream', 'Background'],
  ['paper', 'Cards'],
  ['ink', 'Primary text'],
  ['ink-soft', 'Secondary text'],
  ['maroon', 'Brand / action'],
  ['maroon-dark', 'Hover / pressed'],
  ['saffron', 'Accent'],
  ['olive', 'Success / veg'],
  ['terracotta', 'Warning / destructive'],
  ['line', 'Borders'],
] as const;

export function DesignPage() {
  return (
    <section aria-labelledby="design-title" className="space-y-6">
      <div>
        <h1 id="design-title" className="text-4xl">
          Design tokens
        </h1>
        <div className="double-rule mt-3 max-w-xs" aria-hidden />
      </div>
      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-5" aria-label="Colour palette">
        {swatches.map(([token, use]) => (
          <li key={token} className="card overflow-hidden">
            <div
              data-testid={`swatch-${token}`}
              className="h-16 border-b border-line"
              style={{ background: `var(--${token})` }}
            />
            <div className="p-3">
              <p className="text-sm font-medium">{token}</p>
              <p className="text-xs text-ink-soft">{use}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
