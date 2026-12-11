const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const html = fs.readFileSync('classnew.html', 'utf8');
const start = html.indexOf('        function renderStudentHomeworkReport()');
const end = html.indexOf('        function updateHomeworkStats()', start);
assert(start > 0 && end > start);
const elements = {
  homeworkReportStudent: { value: '', replaceChildren() { this.options = []; this.value = ''; }, add(option) { this.options.push(option); } },
  homeworkStudentReport: { value: '', focus() {}, select() { this.selected = true; } },
  homeworkCopyReport: {}, homeworkReportMessage: {}
};
let copied = '';
const context = {
  document: { getElementById: id => elements[id] },
  Option: function (text, value) { this.text = text; this.value = value; },
  students: [{ id: 1, number: 1, name: '小明' }, { id: 2, number: 2, name: '小華' }],
  homeworkList: [{ id: 10, name: '國語', due: '2026-12-11' }, { id: 11, name: '數學', due: '2026-12-12' }, { id: 12, name: '自然', due: '2026-12-13' }, { id: 13, name: '社會', due: '2026-12-14' }],
  homeworkChecks: { 10: { 1: 'incomplete' }, 11: { 1: 'needs_correction' }, 12: { 1: 'late' } },
  navigator: { clipboard: { writeText: async value => { copied = value; } } }
};
vm.createContext(context);
vm.runInContext(html.slice(start, end), context);
(async () => {
  context.renderStudentHomeworkReport();
  assert(elements.homeworkCopyReport.disabled);
  elements.homeworkReportStudent.value = '1';
  context.renderStudentHomeworkReport();
  let report = elements.homeworkStudentReport.value;
  assert.match(report, /國語（未交/); assert.match(report, /數學（需訂正/);
  assert.doesNotMatch(report, /自然/); assert.match(report, /1 項尚未檢查/);
  context.homeworkChecks[10][1] = 'completed';
  await context.copyStudentHomeworkReport();
  assert.doesNotMatch(copied, /國語/); assert.match(copied, /數學/);
  elements.homeworkReportStudent.value = '2';
  context.navigator.clipboard.writeText = async () => { throw Error('denied'); };
  await context.copyStudentHomeworkReport();
  assert.match(elements.homeworkStudentReport.value, /小華/);
  assert.match(elements.homeworkStudentReport.value, /4 項尚未檢查/);
  assert(elements.homeworkStudentReport.selected);
  context.students = [];
  context.renderStudentHomeworkReport();
  assert.equal(elements.homeworkStudentReport.value, '');
  assert(elements.homeworkCopyReport.disabled);
  console.log('個別作業報告測試通過');
})().catch(error => { console.error(error); process.exitCode = 1; });
