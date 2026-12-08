import { Button } from "./agent-elements.js"
import type { AgentWidget } from "./agents.js"

export function AgentWidgetFigure({ widget, onPrompt }: { widget: AgentWidget; onPrompt?: (message: string) => void }) {
  return (
    <figure className="trellis-agent-widget">
      <figcaption>{widget.title}</figcaption>
      <WidgetContent widget={widget} />
      {onPrompt && widget.actions?.length ? (
        <div className="trellis-agent-widget-actions">
          {widget.actions.map((action, index) => (
            <Button type="button" variant="outline" key={index} onClick={() => onPrompt(action.prompt)}>
              {action.label}
            </Button>
          ))}
        </div>
      ) : null}
    </figure>
  )
}

function WidgetContent({ widget }: { widget: AgentWidget }) {
  switch (widget.kind) {
    case "metric":
      return <p className="trellis-agent-widget-metric">{widget.value}</p>
    case "chart": {
      const max = Math.max(1, ...widget.points.map(point => point.value))
      return (
        <ul className="trellis-agent-widget-chart" aria-label={widget.title}>
          {widget.points.map((point, index) => (
            <li key={index}>
              <span>{point.label}</span>
              <meter aria-label={point.label} min={0} max={max} value={point.value} />
              <span>{point.value}</span>
            </li>
          ))}
        </ul>
      )
    }
    case "table":
      return (
        <div className="trellis-agent-widget-table">
          <table aria-label={widget.title}>
            <thead><tr>{widget.columns.map((column, index) => <th scope="col" key={index}>{column}</th>)}</tr></thead>
            <tbody>
              {widget.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )
  }
}
