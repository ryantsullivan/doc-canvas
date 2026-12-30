import { Strips } from '@doc-canvas/diagram/kit';

export const width = 720;

export default function RepairTime() {
  return (
    <Strips
      heading={{
        id: 'heading',
        label: 'Nine of the 14 days of a repair are waiting for a part',
        note: 'Days from the call to a working lift',
      }}
      rows={[
        {
          id: 'now',
          label: 'Now',
          end: '14 days',
          parts: [
            { id: 'report', label: 'Report', value: 2 },
            { id: 'visit', label: 'Visit', value: 1 },
            { id: 'wait', label: 'Waiting', value: 9, tone: 'mid', note: 'For one small part' },
            { id: 'repair', label: 'Repair', value: 2 },
          ],
        },
        {
          id: 'later',
          label: 'Parts on site',
          end: '5 days',
          parts: [
            { id: 'report-2', label: 'Report', value: 2 },
            { id: 'visit-2', label: 'Visit', value: 1 },
            { id: 'repair-2', label: 'Repair', value: 2 },
          ],
        },
      ]}
    />
  );
}
