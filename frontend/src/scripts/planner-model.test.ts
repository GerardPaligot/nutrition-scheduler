import { expect, test } from 'vitest';
import { addDays, dayLabel, groupDinerIds, plannedPortions, weekDates } from './planner-model';

test('the seven calendar dates cross a year boundary without skipping Sunday', () => {
  expect(weekDates('2026-12-28')).toEqual([
    '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03',
  ]);
  expect(addDays('2026-12-28', 7)).toBe('2027-01-04');
});

test('calendar shifts and labels use civil dates across a clock change', () => {
  expect(addDays('2027-03-28', 1)).toBe('2027-03-29');
  expect(dayLabel('2027-03-28')).toBe('Sunday, Mar 28');
});

test('group shortcuts select individual diners and the default uses one portion each', () => {
  const members = [
    { id: 1, role: 'ADULT' }, { id: 2, role: 'ADULT' }, { id: 3, role: 'CHILD' }, { id: 4, role: 'CHILD' },
  ] as const;
  expect(groupDinerIds('parents', [...members])).toEqual([1, 2]);
  expect(groupDinerIds('kids', [...members])).toEqual([3, 4]);
  expect(plannedPortions(groupDinerIds('everyone', [...members]), null)).toBe(4);
  expect(plannedPortions([3], null)).toBe(1);
  expect(plannedPortions([1, 3], 6)).toBe(6);
});
