// Unit tests for src/lib/week.ts and src/lib/releases.ts. Run: npm run test:releases (Node 24 strips the types itself).
import test from 'node:test'
import assert from 'node:assert/strict'
import { FIRST_WEEK, addWeeks, bangkokToday, currentWeekStart, mondayOf, parseWeekParam, weekLabel, weekRange, weekRangeShort } from '../src/lib/week.ts'
import { longDate, roundRobin, shortDate, volumeText } from '../src/lib/releases.ts'

const D = '–'

test('volumeText: one volume, ranges, gaps', () => {
  assert.equal(volumeText([15], 1, 0), 'Vol. 15')
  assert.equal(volumeText([3, 4, 5], 3, 0), `Vol. 3${D}5`)
  assert.equal(volumeText([3, 5], 2, 0), 'Vol. 3, 5')
  assert.equal(volumeText([1, 2, 3, 7], 4, 0), `Vol. 1${D}3, 7`)
  assert.equal(volumeText([5, 3, 4, 4], 3, 0), `Vol. 3${D}5`, 'unsorted and duplicate input')
})

test('volumeText: more than 3 segments collapses to min-max and a count', () => {
  assert.equal(volumeText([1, 3, 5, 7, 9], 5, 0), `Vol. 1${D}9 · 5 vols`)
  assert.equal(volumeText([1, 3, 5, 7], 4, 0), `Vol. 1${D}7 · 4 vols`)
  assert.equal(volumeText([1, 3, 5], 3, 0), 'Vol. 1, 3, 5', 'exactly 3 segments stay as written')
})

test('volumeText: non-integers are written as they are and never merged into ranges', () => {
  assert.equal(volumeText([10.5], 1, 0), 'Vol. 10.5')
  assert.equal(volumeText([10, 10.5, 11], 3, 0), 'Vol. 10, 10.5, 11')
})

test('volumeText: specials and unnumbered books', () => {
  assert.equal(volumeText([], 0, 1), 'Special edition')
  assert.equal(volumeText([], 0, 3), '3 special editions')
  assert.equal(volumeText([2], 1, 1), 'Vol. 2 + 1 special')
  assert.equal(volumeText([2, 3], 2, 2), `Vol. 2${D}3 + 2 special`)
  assert.equal(volumeText([], 1, 0), '1 book')
  assert.equal(volumeText([], 4, 0), '4 books')
  assert.equal(volumeText([], 2, 1), '2 books + 1 special')
})

test('shortDate / longDate for the three kinds', () => {
  assert.equal(shortDate('2026-12-02', 'added'), '2 Dec')
  assert.equal(shortDate('2026-12-02', 'released'), '2 Dec')
  assert.equal(shortDate('2026-12-01', 'released_month'), 'Dec')
  assert.equal(longDate('2026-11-30', 'added'), 'added 30 November')
  assert.equal(longDate('2026-12-02', 'released'), 'out 2 December')
  assert.equal(longDate('2026-12-01', 'released_month'), 'out in December')
  assert.equal(shortDate('garbage', 'added'), '')
})

test('mondayOf: month and year boundaries, Sunday, Monday', () => {
  assert.equal(mondayOf('2026-12-04'), '2026-11-30', 'Friday, across the month boundary')
  assert.equal(mondayOf('2027-01-01'), '2026-12-28', 'Friday, across the year boundary')
  assert.equal(mondayOf('2026-12-06'), '2026-11-30', 'Sunday belongs to the week that started the Monday before')
  assert.equal(mondayOf('2026-11-30'), '2026-11-30', 'Monday stays')
  assert.equal(mondayOf('2026-03-01'), '2026-02-23')
})

test('addWeeks', () => {
  assert.equal(addWeeks('2026-11-30', 1), '2026-12-07')
  assert.equal(addWeeks('2026-11-30', -2), '2026-11-16')
  assert.equal(addWeeks('2026-12-28', 1), '2027-01-04')
})

test('bangkokToday flips at 17:00:00 UTC', () => {
  assert.equal(bangkokToday(new Date('2026-12-03T16:59:59Z')), '2026-12-03')
  assert.equal(bangkokToday(new Date('2026-12-03T17:00:00Z')), '2026-12-04')
  assert.equal(bangkokToday(new Date('2026-12-31T17:00:00Z')), '2027-01-01')
})

test('currentWeekStart follows Bangkok, not UTC', () => {
  // Sunday 6 Dec 23:59 Bangkok is still the week of 30 Nov; one minute later it is the week of 7 Dec.
  assert.equal(currentWeekStart(new Date('2026-12-06T16:59:59Z')), '2026-11-30')
  assert.equal(currentWeekStart(new Date('2026-12-06T17:00:00Z')), '2026-12-07')
})

test('parseWeekParam: garbage, future, before the first week, mid-week', () => {
  const now = new Date('2026-12-04T05:00:00Z') // Friday 4 Dec, week of 30 Nov
  assert.equal(parseWeekParam(null, now), '2026-11-30')
  assert.equal(parseWeekParam('', now), '2026-11-30')
  assert.equal(parseWeekParam('banana', now), '2026-11-30')
  assert.equal(parseWeekParam('2026-13-45', now), '2026-11-30', 'impossible month')
  assert.equal(parseWeekParam('2026-02-31', now), '2026-11-30', 'impossible day')
  assert.equal(parseWeekParam('2027-06-07', now), '2026-11-30', 'future week -> the current one')
  assert.equal(parseWeekParam('2026-01-05', now), FIRST_WEEK, 'before the catalog -> the first week')
  assert.equal(parseWeekParam('2026-11-25', now), '2026-11-23', 'mid-week -> its Monday')
  assert.equal(parseWeekParam('2026-12-06', now), '2026-11-30', 'Sunday of the current week')
  assert.equal(parseWeekParam('2026-11-16', now), '2026-11-16')
})

test('weekLabel and ranges', () => {
  const now = new Date('2026-12-04T05:00:00Z')
  assert.equal(weekLabel('2026-11-30', now), 'This week')
  assert.equal(weekLabel('2026-11-23', now), 'Last week')
  assert.equal(weekLabel('2026-11-16', now), 'Week of 16 Nov')
  assert.equal(weekRange('2026-11-30'), `Mon 30 Nov ${D} Sun 6 Dec`)
  assert.equal(weekRange('2026-12-28'), `Mon 28 Dec ${D} Sun 3 Jan`)
  assert.equal(weekRangeShort('2026-11-23'), `23 Nov ${D} 29 Nov`)
})

test('roundRobin: one card per publisher per round, caps respected', () => {
  const item = (k) => ({ key: k })
  const groups = [
    { items: [item('a1'), item('a2'), item('a3'), item('a4')] },
    { items: [item('b1')] },
    { items: [item('c1'), item('c2')] },
  ]
  assert.deepEqual(roundRobin(groups, 3, 16).map((i) => i.key), ['a1', 'b1', 'c1', 'a2', 'c2', 'a3'])
  assert.deepEqual(roundRobin(groups, 3, 4).map((i) => i.key), ['a1', 'b1', 'c1', 'a2'])
})
