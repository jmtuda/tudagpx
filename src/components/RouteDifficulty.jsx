const levels = ["Muy baja", "Baja", "Media", "Alta", "Muy alta"];

// Missing legacy metadata is displayed as unrated; never infer or persist a score.
function validDifficulty(value) {
  return Number.isInteger(value) && value >= 1 && value <= 5 ? value : null;
}

export function RouteDifficulty({ label, value, onChange, id }) {
  const rating = validDifficulty(value);
  if (onChange) {
    return (
      <div className="difficulty-field">
        <label htmlFor={id}>{label}</label>
        <select id={id} value={rating ?? ""} onChange={(event) => onChange(event.target.value === "" ? null : Number(event.target.value))}>
          <option value="">Sin valorar</option>
          {levels.map((text, index) => <option key={text} value={index + 1}>{index + 1} · {text}</option>)}
        </select>
      </div>
    );
  }
  return (
    <div className="route-difficulty" role="group" aria-label={label}>
      <span className="difficulty-label">{label}</span>
      <div className="difficulty-scale" aria-hidden="true">
        {levels.map((text, index) => <span key={text} className={`difficulty-step difficulty-level-${index + 1}${rating === index + 1 ? " is-current" : ""}`} data-active={rating === index + 1}>{index + 1}</span>)}
      </div>
      <span className="difficulty-value">{rating === null ? "Sin valorar" : `${rating} de 5 · ${levels[rating - 1]}`}</span>
    </div>
  );
}
