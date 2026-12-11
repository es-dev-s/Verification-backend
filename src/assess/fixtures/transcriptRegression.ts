/**
 * Regression transcript fixtures with expected values.
 * Synthetic text only — no real applicant documents.
 */

/** 2-page Chemical Engineering transcript: 40 subjects; Chemical must rank above ET. */
export const CHEMICAL_2PAGE_40 = {
  id: "chemical-2page-40",
  title: "Bachelor of Engineering (Chemical)",
  expectedSubjectCount: 40,
  expectedDurationYears: 4,
  expectedTopAnzsco: "233111",
  mustRankAboveAnzsco: "233914",
  text: `
--- page 1 ---
UNIVERSITY OF EXAMPLE
Academic Transcript
Name: A. Chemist
Programme: Bachelor of Engineering (Chemical)
Total subjects: 40

Year 1 Semester 1
CH101 Engineering Mathematics I A
CH102 Engineering Physics A
CH103 Engineering Chemistry B+
CH104 Engineering Mechanics A-
CH105 Engineering Drawing A
Year 1 Semester 2
CH106 Engineering Mathematics II A
CH107 Material and Energy Balances A
CH108 Computer Programming B
CH109 Workshop Practice A
CH110 Communication Skills B+

Year 2 Semester 1
CH201 Chemical Engineering Thermodynamics A
CH202 Fluid Mechanics A
CH203 Organic Chemistry B+
CH204 Strength of Materials B
CH205 Numerical Methods A
Year 2 Semester 2
CH206 Heat Transfer A
CH207 Mass Transfer I A
CH208 Process Calculations B+
CH209 Instrumental Methods A
CH210 Engineering Economy B

--- page 2 ---
Year 3 Semester 1
CH301 Mass Transfer II A
CH302 Chemical Reaction Engineering A
CH303 Process Dynamics and Control A
CH304 Transport Phenomena B+
CH305 Chemical Technology A
Year 3 Semester 2
CH306 Plant Design and Economics A
CH307 Separation Processes A
CH308 Biochemical Engineering B
CH309 Process Modelling A
CH310 Safety and Hazard Analysis A-

Year 4 Semester 1
CH401 Process Equipment Design A
CH402 Petroleum Refining Engineering A
CH403 Environmental Engineering B+
CH404 Elective Polymer Technology A
CH405 Industrial Training A
Year 4 Semester 2
CH406 Final Year Project A
CH407 Process Optimisation A
CH408 Plant Utilities B+
CH409 Professional Practice A
CH410 Seminar A
`.trim(),
};

/** UK 3-year BEng with Year 1–3 blocks; duration must be 3 years. */
export const UK_BENG_3YR = {
  id: "uk-beng-3yr",
  title: "BEng (Hons) Mechanical Engineering",
  expectedSubjectCount: 18,
  expectedDurationYears: 3,
  text: `
UNIVERSITY OF MIDLANDS
BEng (Hons) Mechanical Engineering
Name: J. Taylor
Mode of study: Full-time
Award date: July 2019

Year 1
ME1101 Engineering Mathematics A
ME1102 Engineering Mechanics A
ME1103 Materials and Manufacturing B
ME1104 Engineering Design A
ME1105 Thermofluids B+
ME1106 Electrical Science A-

Year 2
ME2201 Solid Mechanics A
ME2202 Dynamics and Control A
ME2203 Thermodynamics A
ME2204 Fluid Mechanics B+
ME2205 Manufacturing Systems A
ME2206 Mathematics for Engineers B

Year 3
ME3301 Machine Design A
ME3302 Heat Transfer A
ME3303 Finite Element Analysis B+
ME3304 Individual Project A
ME3305 Industrial Management A
ME3306 Sustainable Engineering B
`.trim(),
};

/**
 * Mechanical transcript with a supplementary / re-exam block.
 * Duration still comes from the main Year/Semester terms; the re-exam block
 * is not an extra term, and retaken subjects are not double-counted.
 */
export const MECHANICAL_WITH_REEXAM = {
  id: "mechanical-reexam",
  title: "Bachelor of Engineering (Mechanical)",
  expectedSubjectCount: 16,
  expectedDurationYears: 4,
  /** Unique subject codes after dedupe (re-exam of ME203 / ME302 must not add rows). */
  expectedUniqueCodes: [
    "ME101",
    "ME102",
    "ME103",
    "ME104",
    "ME201",
    "ME202",
    "ME203",
    "ME204",
    "ME301",
    "ME302",
    "ME303",
    "ME304",
    "ME401",
    "ME402",
    "ME403",
    "ME404",
  ],
  text: `
STATE BOARD OF TECHNICAL EDUCATION
Bachelor of Engineering (Mechanical)
Name: R. Mechanic
Date of Admission: June 2015
Date of Completion: May 2019

Year 1 Semester 1
ME101 Engineering Mathematics A
ME102 Engineering Graphics B+
Year 1 Semester 2
ME103 Engineering Physics A
ME104 Basic Electrical Engineering B

Year 2 Semester 1
ME201 Engineering Mechanics A
ME202 Manufacturing Processes B+
Year 2 Semester 2
ME203 Thermodynamics B
ME204 Fluid Mechanics A

Year 3 Semester 1
ME301 Theory of Machines A
ME302 Machine Design C
Year 3 Semester 2
ME303 Heat Transfer A
ME304 CAD/CAM B+

Year 4 Semester 1
ME401 Refrigeration and Air Conditioning A
ME402 Industrial Engineering B+
Year 4 Semester 2
ME403 Final Year Project A
ME404 Professional Practice A

Supplementary Examination November 2019
ME203 Thermodynamics C+
Re-exam May 2020
ME302 Machine Design B-
`.trim(),
};

/**
 * Canadian BEng Engineering Management (business-mix): 36 enrolled subjects
 * (22 business + 6 engineering + 8 foundation). An elective-options menu and a
 * table header must not push the counted total to 40.
 */
export const ENG_MGMT_BUSINESS_MIX_36 = {
  id: "eng-mgmt-business-mix-36",
  title: "Bachelor of Engineering in Engineering Management",
  expectedSubjectCount: 36,
  expectedDurationYears: 4,
  text: `
UNIVERSITY OF EXAMPLE — CANADA
Bachelor of Engineering in Engineering Management
Name: A. Student
Total subjects: 36

Fall 2017
Code Subject Title Credits Grade
EM101 Engineering Mathematics I A
EM102 Engineering Physics A
EM103 Programming Fundamentals B+
EM104 Technical Communication A
EM105 Principles of Management A-

Winter 2018
EM111 Engineering Mathematics II A
EM112 Engineering Economics B+
EM113 Financial Accounting A
EM114 Microeconomics B
EM115 Organisational Behaviour A

Fall 2018
EM201 Engineering Mechanics A
EM202 Marketing Management B+
EM203 Business Law A
EM204 Macroeconomics B
EM205 Human Resource Management A-

Winter 2019
EM211 Engineering Drawing A
EM212 Corporate Finance B+
EM213 Operations Management A
EM214 Cost and Management Accounting B
EM215 Business Communication A

Fall 2019
EM301 Manufacturing Processes A
EM302 Project Management B+
EM303 Strategic Management A
EM304 Supply Chain Management B
EM305 Entrepreneurship and Innovation A-

Winter 2020
EM311 Engineering Materials A
EM312 Management Information Systems B+
EM313 Business Analytics A
EM314 Business Ethics B
EM315 Industrial Safety Engineering A

Fall 2020
EM401 Quality Engineering A
EM402 Technology Management B+
EM403 Leadership and Negotiation A
EM404 Contract and Procurement Management B
EM405 Engineering Economics and Finance A-

Winter 2021
EM411 Capstone Project A
---
Elective options (choose two — not enrolled unless graded above):
EM421 Digital Marketing
EM422 Retail Management
EM423 Investment Analysis
EM424 E-Commerce
Code Subject Title Credits Grade
`.trim(),
};

export const TRANSCRIPT_REGRESSION_FIXTURES = [
  CHEMICAL_2PAGE_40,
  UK_BENG_3YR,
  MECHANICAL_WITH_REEXAM,
  ENG_MGMT_BUSINESS_MIX_36,
] as const;
