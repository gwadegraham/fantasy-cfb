// How a score happened, read from CFBD's play text (modules/play-text.js).
// The lines are real 2026 ones. What matters most is the null cases: an alert
// with no detail is fine, one naming the wrong player is not.
const { describeScore, twoPointKind } = require('../modules/play-text');

describe('describeScore', () => {
    test.each([
        ['(05:39) No Huddle-Shotgun #16 A.Manning pass complete short right to #0 R.Brown caught at MS ST02, for 4 yards to the MS ST00 TOUCHDOWN, clock 05:35',
            6, 'A. Manning 4-yd TD pass to R. Brown'],
        ['(07:45) Shotgun #7 B.Pribula pass complete short right to #4 J.Gibson for 6 yards to the NSU00 TOUCHDOWN, clock 07:39, 1ST DOWN',
            7, 'B. Pribula 6-yd TD pass to J. Gibson'],
        ['(01:51) Shotgun #7 J.Mandal rush middle for 15 yards gain to the OST00 TOUCHDOWN, clock 01:47, 1ST DOWN', 6, 'J. Mandal 15-yd TD run'],
        ['(07:34) Shotgun #12 L.Duncan pass intercepted by #32 D.Barksdale at NEV26 #32 D.Barksdale return 26 yards to the NEV00 TOUCHDOWN, clock 07:33',
            6, 'D. Barksdale 26-yd interception return TD'],
        ['(09:14) #10 J.Mateer rush middle for 13 yards loss to the UGA15 fumbled by #10 J.Mateer at UGA10 recovered by UGA #9 C.Cole at UGA15 #9 C.Cole return 85 yards to the OU 00 TOUCHDOWN, clock 08:58',
            6, 'C. Cole 85-yd fumble return TD'],
        ['(11:28) #47 B.Braun punt 50 yards to the UNM29 #16 M.Beltran, Jr. return 71 yards to the UTEP00 TOUCHDOWN, clock 11:07', 6, 'M. Beltran, Jr. 71-yd punt return TD'],
        ['(11:12) #3 L.Rehkow kickoff 65 yards to the TXST00 #5 J.Jenkins return 100 yards to the USU00 TOUCHDOWN, clock 10:58', 6, 'J. Jenkins 100-yd kickoff return TD'],
        ['(00:03) #19 B.Craig field goal attempt from 27 yards NO GOOD blocked by #33 L.Harris III, clock 07:16 recovered by KU #0 A.Alexander at KU12 #0 A.Alexander return 88 yards to the MU00 TOUCHDOWN',
            6, 'A. Alexander 88-yd return TD'],
        ['(06:09) #95 E.Gurney punt 49 yards to the BYU00 #19 T.Bachmeier return 0 yards to the ISU00 TOUCHDOWN, clock 06:00', 6, 'T. Bachmeier punt return TD'],
        ['#12 K.Moss return 0 yards to the ISU00 TOUCHDOWN', 6, 'K. Moss return TD'],
        ['(11:10) #92 J.Echeverria Lozano field goal attempt from 39 yards GOOD (H: #42 D.Drennan, LS: #46 L.Raab), clock 11:06', 3, 'J. Echeverria Lozano 39-yd field goal']
    ])('%s', (play, delta, expected) => expect(describeScore(play, delta)).toBe(expected));

    test.each([
        ['the extra point', '(T. Kenner KICK)', 7],
        ['a stoppage', 'Timeout Minnesota, clock 11:49', 3],
        ['a missed kick', '(00:03) #84 J.McFadden field goal attempt from 57 yards NO GOOD', 3],
        ['a play called back', 'PENALTY OSU #7 J.Mandal rush middle for 15 yards gain to the OST00 TOUCHDOWN NO PLAY', 6],
        ['a fumble into the end zone with no return', '(12:00) #4 T.McLeish rush for 10 yards loss to the UNH26 fumbled by #4 T.McLeish recovered by SYR #2 Z.Moultrie-Goddard at UNH26 TOUCHDOWN', 6],
        ['a receiver left blank', 'Shotgun #5 D.Purdie pass complete short middle to  for 34 yards to the JMU00 TOUCHDOWN', 6],
        ['two scores in one poll', '#7 J.Mandal rush middle for 15 yards gain to the OST00 TOUCHDOWN', 14],
        ['no text', undefined, 6]
    ])('says nothing for %s', (_, play, delta) => expect(describeScore(play, delta)).toBeNull());

    test('says nothing when the play is from earlier in the game', () => {
        const play = '(05:39) #7 J.Mandal rush middle for 15 yards gain to the OST00 TOUCHDOWN, clock 05:35';
        expect(describeScore(play, 6, '5:31')).toBe('J. Mandal 15-yd TD run');
        expect(describeScore(play, 6, '1:10')).toBeNull();
    });
});

test('twoPointKind tells a conversion from a safety, and admits when it cannot', () => {
    expect(twoPointKind('(N. Billoups pass to W. Hobgood GOOD for Two-Point Conversion)')).toBe('conversion');
    expect(twoPointKind('#7 J.Mandal sacked for loss of 7 yards to the FST00 (#7 A.Graham). #7 A.Graham SAFETY, clock 05:15')).toBe('safety');
    expect(twoPointKind('End of 1st quarter.')).toBeNull();
    expect(twoPointKind(undefined)).toBeNull();
});
