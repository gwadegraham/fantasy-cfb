// The degraded-run JobRun message must carry the ingest failure reason. It is
// the only record that survives the night: Heroku's log buffer had rotated the
// mass-create line out by morning on every one of seven failed ingests (Dec 2026).
jest.mock('../modules/score-update', () => ({ runFullUpdate: jest.fn() }));
jest.mock('../modules/active-season', () => ({ activeSeason: () => 2026 }));
jest.mock('../modules/job-logger', () => ({
    startRun: jest.fn(async () => 'run-1'),
    finishRun: jest.fn(async () => {})
}));
jest.mock('../modules/job-mailer', () => ({
    sendJobEmail: jest.fn(async () => {}),
    emailOnSuccess: () => false
}));

const { runFullUpdate } = require('../modules/score-update');
const { finishRun } = require('../modules/job-logger');
const { sendJobEmail } = require('../modules/job-mailer');
const { makeJob } = require('../modules/score-job');

const base = { week: 1, seasonType: 'postseason', gamesNew: 0, gamesUpdated: 0, teams: 0 };

describe('score job: degraded-run message', () => {
    beforeEach(() => { finishRun.mockClear(); sendJobEmail.mockClear(); });

    it('names the ingest error in the JobRun message and the email', async () => {
        runFullUpdate.mockResolvedValue({ ...base, ingestFailed: 'postseason', ingestError: 'CFBD 429: rate limited (HTTP 400)' });
        await makeJob({ jobName: 'daily-scores', label: 'Daily Update' })();

        const [, status, message] = finishRun.mock.calls[0];
        expect(status).toBe('success');
        expect(message).toMatch(/^Scored on stored games only — postseason ingest failed \(CFBD 429: rate limited \(HTTP 400\)\) · Updated postseason week 1/);
        expect(sendJobEmail.mock.calls[0][0].rows).toContainEqual(['Ingest error', 'CFBD 429: rate limited (HTTP 400)']);
    });

    it('caps a long reason so one bad body cannot bloat the row', async () => {
        runFullUpdate.mockResolvedValue({ ...base, ingestFailed: 'postseason', ingestError: 'x'.repeat(1000) });
        await makeJob({ jobName: 'daily-scores', label: 'Daily Update' })();
        const message = finishRun.mock.calls[0][2];
        expect(message).toContain('x'.repeat(300) + ') ·');
        expect(message).not.toContain('x'.repeat(301));
    });

    it('leaves a clean run message unchanged', async () => {
        runFullUpdate.mockResolvedValue({ ...base, ingestFailed: null, ingestError: null });
        await makeJob({ jobName: 'daily-scores', label: 'Daily Update' })();
        expect(finishRun.mock.calls[0][2]).toMatch(/^Updated postseason week 1 · 0 new \/ 0 updated games/);
    });
});
