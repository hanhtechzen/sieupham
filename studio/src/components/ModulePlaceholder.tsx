interface Props {
  title: string;
  phase: string;
  description: string;
  features: string[];
}

export function ModulePlaceholder({ title, phase, description, features }: Props) {
  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">{title}</h1>
          <p className="page-desc">{description}</p>
        </div>
        <span className="pill">{phase}</span>
      </div>

      <div className="card">
        <h2 className="card-title">Kế hoạch triển khai module</h2>
        <ul style={{ margin: 0, paddingLeft: 20, lineHeight: 1.8, color: 'var(--muted)' }}>
          {features.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      </div>
    </>
  );
}
