const byId = (id) => document.getElementById(id)
const termSelect = byId("term-select")
const campusSelect = byId("campus-select")
const frame = byId("trend-frame")
const canvas = byId("trend-canvas")
const tooltip = byId("trend-tooltip")

const count = new Intl.NumberFormat("en-US")
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 })
const percentage = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 })
const signedPercentage = new Intl.NumberFormat("en-US", {
  style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero"
})
const stages = [
  ["Applications", "applications"],
  ["Admitted", "admitted"],
  ["Deposits", "deposited"],
  ["Enrolled", "enrolled"]
]
const tickCount = 4

let trend = null
let activeMonth = null
let chartBounds

function sum(values) {
  return values.reduce((total, value) => total + value, 0)
}

function rate(part, total) {
  return total > 0 ? percentage.format(part / total) : "—"
}

function lineTotals(campuses, property, length) {
  return Array.from({ length }, (_, index) => sum(campuses.map((campus) => campus[property][index])))
}

function stats(campuses) {
  return {
    applications: sum(campuses.map(({ applications }) => sum(applications))),
    prior: sum(campuses.map(({ priorApplications }) => sum(priorApplications))),
    admitted: sum(campuses.map(({ admitted }) => admitted)),
    deposited: sum(campuses.map(({ deposited }) => deposited)),
    enrolled: sum(campuses.map(({ enrolled }) => enrolled))
  }
}

function updateMetrics(totals) {
  for (const [, key] of stages) byId(`metric-${key}`).textContent = count.format(totals[key])
  const delta = byId("metric-application-delta")
  const change = totals.prior ? (totals.applications - totals.prior) / totals.prior : null
  delta.textContent = change === null ? "—" : signedPercentage.format(change)
  delta.dataset.direction = change < 0 ? "down" : "up"
  byId("metric-admit-rate").textContent = rate(totals.admitted, totals.applications)
  byId("metric-deposit-rate").textContent = rate(totals.deposited, totals.admitted)
  byId("metric-enroll-rate").textContent = rate(totals.enrolled, totals.admitted)
}

function bar(name, value, maximum, selected = false) {
  const row = document.createElement("div")
  row.className = "bar-row"
  if (selected) row.dataset.selected = "true"
  const label = document.createElement("div")
  label.className = "bar-label"
  const caption = document.createElement("span")
  caption.textContent = name
  const number = document.createElement("strong")
  number.textContent = count.format(value)
  label.append(caption, number)
  const progress = document.createElement("progress")
  progress.max = Math.max(1, maximum)
  progress.value = value
  progress.setAttribute("aria-hidden", "true")
  row.append(label, progress)
  return row
}

function updateBars(term, selectedCampus, totals, campusNames) {
  byId("funnel").replaceChildren(
    ...stages.map(([name, key]) => bar(name, totals[key], totals.applications))
  )
  const campuses = term.campuses
    .map(({ id, applications }) => ({ id, name: campusNames.get(id), applications: sum(applications) }))
    .sort((first, second) => second.applications - first.applications)
  const maximum = Math.max(...campuses.map(({ applications }) => applications))
  byId("campus-breakdown").replaceChildren(
    ...campuses.map(({ id, name, applications }) => bar(name, applications, maximum, id === selectedCampus))
  )
}

function updateTable(scope) {
  byId("table-caption").textContent = `Monthly application counts for ${scope}`
  byId("monthly-data").replaceChildren(...trend.months.map((month, index) => {
    const row = document.createElement("tr")
    const label = document.createElement("th")
    label.scope = "row"
    label.textContent = month
    row.append(label)
    for (const series of [trend.current, trend.prior]) {
      const value = document.createElement("td")
      value.textContent = count.format(series[index])
      row.append(value)
    }
    return row
  }))
}

function tickInterval(maximum) {
  const ideal = Math.max(1, maximum / tickCount)
  const power = 10 ** Math.floor(Math.log10(ideal))
  const factor = [1, 2, 2.5, 5, 10].find((step) => step * power >= ideal)
  return power * factor
}

function trace(context, points) {
  for (const [index, [x, y]] of points.entries()) {
    if (index === 0) context.moveTo(x, y)
    else context.lineTo(x, y)
  }
}

function drawTrend() {
  if (!trend) return
  const { width, height } = frame.getBoundingClientRect()
  if (width < 100 || height < 100) return
  const pixels = Math.min(window.devicePixelRatio || 1, 2)
  canvas.width = Math.round(width * pixels)
  canvas.height = Math.round(height * pixels)
  const context = canvas.getContext("2d")
  if (!context) return
  context.scale(pixels, pixels)

  const font = getComputedStyle(document.documentElement).getPropertyValue("--font-sans")
  context.font = `11px ${font}`
  context.lineJoin = "round"
  context.lineCap = "round"

  const top = 15
  const baseline = height - 27
  const left = 41
  const right = width - 19
  chartBounds = { left, right }
  const interval = tickInterval(Math.max(...trend.current, ...trend.prior))
  const x = (index) => left + index * (right - left) / Math.max(1, trend.months.length - 1)
  const y = (value) => baseline - value * (baseline - top) / (interval * tickCount)

  context.textAlign = "right"
  context.textBaseline = "middle"
  context.fillStyle = "#55665e"
  for (let tick = 0; tick <= tickCount; tick += 1) {
    const value = tick * interval
    const row = y(value)
    context.strokeStyle = tick === 0 ? "#cedbd1" : "#e6eee7"
    context.beginPath()
    context.moveTo(left, row)
    context.lineTo(right, row)
    context.stroke()
    context.fillText(compact.format(value), left - 9, row)
  }

  context.textAlign = "center"
  trend.months.forEach((month, index) => context.fillText(month, x(index), baseline + 16))

  const current = trend.current.map((value, index) => [x(index), y(value)])
  const prior = trend.prior.map((value, index) => [x(index), y(value)])
  const fill = context.createLinearGradient(0, top, 0, baseline)
  fill.addColorStop(0, "#dcebe1")
  fill.addColorStop(1, "#f4f8f4")
  context.fillStyle = fill
  context.beginPath()
  trace(context, current)
  context.lineTo(right, baseline)
  context.lineTo(left, baseline)
  context.closePath()
  context.fill()

  context.strokeStyle = "#728075"
  context.lineWidth = 1.7
  context.setLineDash([5, 5])
  context.beginPath()
  trace(context, prior)
  context.stroke()
  context.setLineDash([])

  context.strokeStyle = "#28654b"
  context.lineWidth = 2.5
  context.beginPath()
  trace(context, current)
  context.stroke()
  context.fillStyle = "#28654b"
  for (const [px, py] of current) {
    context.beginPath()
    context.arc(px, py, 2.8, 0, 2 * Math.PI)
    context.fill()
  }

  if (activeMonth !== null) {
    const [px, py] = current[activeMonth]
    context.strokeStyle = "#65947a"
    context.lineWidth = 1
    context.beginPath()
    context.moveTo(px, top)
    context.lineTo(px, baseline)
    context.stroke()
    context.beginPath()
    context.arc(px, py, 5, 0, 2 * Math.PI)
    context.fill()
  }
}

function changeHover(index) {
  if (index === activeMonth) return
  activeMonth = index
  tooltip.hidden = index === null
  if (index !== null) {
    const month = document.createElement("strong")
    month.textContent = trend.months[index]
    const values = document.createElement("span")
    values.textContent = `${count.format(trend.current[index])} this cycle · ${count.format(trend.prior[index])} prior`
    tooltip.replaceChildren(month, values)
  }
  drawTrend()
}

canvas.addEventListener("pointermove", (event) => {
  if (!trend || !chartBounds) return
  const px = event.clientX - frame.getBoundingClientRect().left
  const ratio = (px - chartBounds.left) / (chartBounds.right - chartBounds.left)
  changeHover(ratio >= 0 && ratio <= 1 ? Math.round(ratio * (trend.months.length - 1)) : null)
})
canvas.addEventListener("pointerleave", () => changeHover(null))
new ResizeObserver(drawTrend).observe(frame)

function optionList(select, options) {
  select.replaceChildren(...options.map(({ id, name }) => new Option(name, id)))
  select.disabled = false
}

function render(data, campusNames) {
  const term = data.terms.find(({ id }) => id === termSelect.value)
  const campusId = campusSelect.value
  const campusName = campusId === "all" ? "All campuses" : campusNames.get(campusId)
  const selected = term.campuses.filter(({ id }) => campusId === "all" || id === campusId)
  const totals = stats(selected)

  document.body.dataset.termId = term.id
  document.body.dataset.campusId = campusId
  const scope = `${term.name}, ${campusName}`

  updateMetrics(totals)
  updateBars(term, campusId, totals, campusNames)
  trend = {
    months: term.months,
    current: lineTotals(selected, "applications", term.months.length),
    prior: lineTotals(selected, "priorApplications", term.months.length)
  }
  activeMonth = null
  tooltip.hidden = true
  updateTable(scope)
  drawTrend()
  byId("dashboard-status").textContent = `${scope}. ${count.format(totals.applications)} applications.`

  document.dispatchEvent(new CustomEvent("enrollment:context", {
    detail: { termId: term.id, campusId, termName: term.name, campusName }
  }))
}

try {
  const response = await fetch("/enrollment-data.json")
  if (!response.ok) throw new Error("Enrollment data unavailable")
  const data = await response.json()
  const campusNames = new Map(data.campuses.map(({ id, name }) => [id, name]))
  optionList(termSelect, data.terms)
  optionList(campusSelect, [{ id: "all", name: "All campuses" }, ...data.campuses])
  termSelect.value = data.defaultTermId
  render(data, campusNames)
  termSelect.addEventListener("change", () => render(data, campusNames))
  campusSelect.addEventListener("change", () => render(data, campusNames))
} catch {
  byId("dashboard-status").textContent = ""
  byId("dashboard-error").hidden = false
  termSelect.disabled = true
  campusSelect.disabled = true
}
