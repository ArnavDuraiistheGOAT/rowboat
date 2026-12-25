import { createStore } from './store.mjs'

const databasePath = process.env.DATABASE_PATH ?? './data/agent-reliability.sqlite'
const store = createStore(databasePath)
try {
  const report = store.report()
  const seconds = (value) => value === null ? '—' : `${(value / 1000).toFixed(2)}s`
  console.log('\nROWBOAT AGENT RELIABILITY')
  console.log('------------------------')
  console.log(`Recorded invocations:       ${report.total}`)
  console.log(`Done:                       ${report.done}`)
  console.log(`Failed:                     ${report.failed}`)
  console.log(`Cancelled:                  ${report.cancelled}`)
  console.log(`Refused:                    ${report.refused}`)
  console.log(`Active:                     ${report.active}`)
  console.log(`Operational success rate:   ${report.operationalSuccessRate === null ? '—' : (report.operationalSuccessRate * 100).toFixed(1) + '%'}`)
  console.log(`Average done duration:      ${seconds(report.averageDoneDurationMs)}`)
  console.log(`Median done duration:       ${seconds(report.medianDoneDurationMs)}`)
  console.log(`P90 done duration:          ${seconds(report.p90DoneDurationMs)}`)
  console.log(`Answer accuracy:            ${report.answerAccuracy === null ? 'Not measured' : (report.answerAccuracy * 100).toFixed(1) + '%'}`)
  console.log('\n' + report.note + '\n')
} finally {
  store.close()
}
