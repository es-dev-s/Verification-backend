/**
 * Synthetic transcript texts for duration-detection tests.
 * Made-up names and data only — no real applicant documents.
 */

/** Sri Lankan style: Level N + Semester, Academic Year ranges. */
export const SRI_LANKAN_LEVEL_SEMESTER = `
UNIVERSITY OF MORATUWA
FACULTY OF ENGINEERING
Academic Transcript
Name: A. Perera
Programme: Bachelor of the Science of Engineering
Date of Admission: 10 January 2015
Date of Award: 15 December 2018

Level 1 Semester 1
Academic Year 2015/2016
CE101 Engineering Mechanics A
CE102 Mathematics I B+

Level 1 Semester 2
Academic Year 2015/2016
CE103 Engineering Drawing A-
CE104 Mathematics II B

Level 2 Semester 1
Academic Year 2016/2017
CE201 Strength of Materials A
CE202 Fluid Mechanics B+

Level 2 Semester 2
Academic Year 2016/2017
CE203 Thermodynamics A
CE204 Electrical Engineering B

Level 3 Semester 1
Academic Year 2017/2018
CE301 Structural Analysis A-
CE302 Geotechnical Engineering B+

Level 3 Semester 2
Academic Year 2017/2018
CE303 Design of Structures A
CE304 Environmental Engineering B

Level 4 Semester 1
Academic Year 2018/2019
CE401 Project Phase I A
CE402 Transportation Engineering B+

Level 4 Semester 2
Academic Year 2018/2019
CE403 Project Phase II A
CE404 Professional Practice A-
`.trim();

/** Indian Sem I–VIII running count. */
export const INDIAN_SEM_I_VIII = `
GUJARAT TECHNOLOGICAL UNIVERSITY
STATEMENT OF GRADES
Name: R. Sharma
Branch: Mechanical Engineering

Semester I
ME101 Engineering Mathematics AA
ME102 Engineering Graphics AB

Semester II
ME201 Physics AA
ME202 Basic Electronics BB

Semester III
ME301 Kinematics AA
ME302 Manufacturing BB

Semester IV
ME401 Fluid Mechanics AA
ME402 Thermodynamics AB

Semester V
ME501 Heat Transfer AA
ME502 Machine Design BB

Semester VI
ME601 Dynamics of Machinery AA
ME602 CAD BB

Semester VII
ME701 Refrigeration AA
ME702 Industrial Engineering AB

Semester VIII
ME801 Project Phase II AA
ME802 Elective BB
`.trim();

/** Year-wise transcript (I–IV Year with I/II Semester). */
export const YEAR_WISE_I_IV = `
JAWAHARLAL NEHRU TECHNOLOGICAL UNIVERSITY
Name: S. Kumar
Course: B.Tech. Civil Engineering

I YEAR
I SEMESTER
CE101 Mathematics I A
CE102 Engineering Mechanics B
II SEMESTER
CE103 Physics A
CE104 Chemistry B

II YEAR
I SEMESTER
CE201 Strength of Materials A
CE202 Surveying B
II SEMESTER
CE203 Fluid Mechanics A
CE204 Building Materials B

III YEAR
I SEMESTER
CE301 Structural Analysis A
CE302 Geotech B
II SEMESTER
CE303 RCC Design A
CE304 Transportation B

IV YEAR
I SEMESTER
CE401 Project Phase I A
CE402 Estimation B
II SEMESTER
CE403 Project Phase II A
CE404 Professional Practice A
`.trim();

/** Combined Masters + Bachelors in one OCR blob (must be split by degree). */
export const MASTERS_PLUS_BACHELORS = {
  bachelorText: `
ANNA UNIVERSITY
B.E. Electronics and Communication Engineering
Name: Priya Nair
Date of Admission: June 2014
Date of Graduation: May 2018

Semester 1
EC101 Circuit Theory A
EC102 Mathematics I B
Semester 2
EC201 Electronic Devices A
EC202 Mathematics II B
Semester 3
EC301 Signals and Systems A
EC302 Digital Electronics B
Semester 4
EC401 Analog Circuits A
EC402 Microprocessors B
Semester 5
EC501 Communication Theory A
EC502 Control Systems B
Semester 6
EC601 VLSI Design A
EC602 Antennas B
Semester 7
EC701 Microwave Engineering A
EC702 Project Phase I B
Semester 8
EC801 Project Phase II A
EC802 Wireless Communication A
`.trim(),
  masterText: `
ANNA UNIVERSITY
M.E. Communication Systems
Name: Priya Nair
Date of Admission: August 2018
Date of Award: June 2020

Semester 1
MC101 Advanced Communication A
MC102 Research Methodology B
Semester 2
MC201 Optical Communication A
MC202 Elective I B
Semester 3
MC301 Wireless Networks A
MC302 Project Phase I B
Semester 4
MC401 Project Phase II A
MC402 Seminar A
`.trim(),
};

/** Repeat / supplementary exam sittings must not add years. */
export const WITH_REPEAT_SITTINGS = `
UNIVERSITY OF COLOMBO
Bachelor of Science in Engineering
Name: K. Fernando
Date of Admission: January 2016
Date of Completion: December 2019

Academic Year 2016/2017
Level 1 Semester 1
EN101 Mathematics A
EN102 Physics B

Academic Year 2016/2017
Level 1 Semester 2
EN103 Chemistry A
EN104 Drawing B

Academic Year 2017/2018
Level 2 Semester 1
EN201 Mechanics A
EN202 Materials B

Academic Year 2017/2018
Level 2 Semester 2
EN203 Thermo A
EN204 Fluids B

Academic Year 2018/2019
Level 3 Semester 1
EN301 Structures A
EN302 Design B

Academic Year 2018/2019
Level 3 Semester 2
EN303 Elective A
EN304 Lab B

Academic Year 2019/2020
Level 4 Semester 1
EN401 Project I A
EN402 Management B

Academic Year 2019/2020
Level 4 Semester 2
EN403 Project II A
EN404 Practice A

Supplementary Examination November 2020
EN203 Thermo C
Repeat Examination May 2021
EN302 Design B-
`.trim();

/** No usable semester/year/date markers — must go to manual review. */
export const NO_USABLE_MARKERS = `
CERTIFICATE OF RESULTS
Name: Jordan Lee
Institution: Coastal Technical College
Programme: Engineering Studies
The candidate has completed the prescribed course of study
and has been awarded the qualification.
Subjects: Mathematics, Physics, Drafting, Workshop Practice,
Electrical Fundamentals, Materials, Project.
Overall Result: Pass
Issued: on completion of studies
`.trim();

/** Odd/Even semester + ordinal forms. */
export const ODD_EVEN_AND_ORDINALS = `
STATE BOARD OF TECHNICAL EDUCATION
Name: A. Patel
Diploma in Mechanical Engineering

1st Year Odd Semester
DM101 Engineering Maths A
DM102 Engineering Drawing B
1st Year Even Semester
DM103 Applied Physics A
DM104 Workshop B

2nd Year Odd Semester
DM201 Strength of Materials A
DM202 Manufacturing B
2nd Year Even Semester
DM203 Thermal Engineering A
DM204 Machine Drawing B

Third Year Odd Semester
DM301 Theory of Machines A
DM302 Design B
Third Year Even Semester
DM303 Industrial Engineering A
DM304 Project A
`.trim();

/** Trimester layout. */
export const TRIMESTER_LAYOUT = `
PACIFIC INSTITUTE OF TECHNOLOGY
Name: M. Chen
Bachelor of Engineering (Electrical)

Year 1 Trimester 1
EE101 Circuits A
Year 1 Trimester 2
EE102 Digital Logic B
Year 1 Trimester 3
EE103 Programming A

Year 2 Trimester 1
EE201 Electronics A
Year 2 Trimester 2
EE202 Signals B
Year 2 Trimester 3
EE203 Power Systems A

Year 3 Trimester 1
EE301 Control A
Year 3 Trimester 2
EE302 Communications B
Year 3 Trimester 3
EE303 Capstone A

Year 4 Trimester 1
EE401 Advanced Power A
Year 4 Trimester 2
EE402 Embedded Systems B
Year 4 Trimester 3
EE403 Final Project A
`.trim();

/** B.Tech with Semester 1–8 headings (Barinder Electrical–style layout). */
export const BARINDER_BTECH_SEMESTERS = `
TECHNICAL UNIVERSITY
B.Tech. Electrical Engineering
Name: B. Candidate
Branch: Electrical Engineering

Semester 1
EE101 Engineering Mathematics A
EE102 Basic Electrical A
Semester 2
EE201 Circuit Theory A
EE202 Engineering Physics B
Semester 3
EE301 Electrical Machines A
EE302 Network Analysis B
Semester 4
EE401 Power Systems A
EE402 Control Systems B
Semester 5
EE501 Power Electronics A
EE502 Microprocessors B
Semester 6
EE601 Electrical Drives A
EE602 Switchgear B
Semester 7
EE701 High Voltage A
EE702 Project Phase I B
Semester 8
EE801 Project Phase II A
EE802 Industrial Training A
`.trim();

/**
 * Barinder Electrical layout as the OCR actually returns it (made-up names and
 * codes): ordinal-word semester headings ("FIRST Semester" … "EIGHTH Semester")
 * in two-column order, one heading glued to the previous token
 * ("MM TOTALEIGHTH Semester"), and a "4th semester" note inside a subject name.
 */
export const BARINDER_OCR_ORDINAL_SEMESTERS = `
--- page 1 ---
OFFICIAL TRANSCRIPT
Dated 28 Feb 2019
This is to certify that Mr./Ms. Sample Candidate has passed Bachelor of Technology (Electrical
Engineering) from Sample Institute of Engineering & Technology, an affiliated college of this University
Nov-2014
SECOND Semester EDP No. 100000002 April-2015
FIRST Semester EDP No. 100000001
Subject Name
TP OM MM Subject Name
Engineering Mathematics-II (XTAM-102)
Engineering Mathematics-I (XTAM-101)
Basic Electrical and Electronics Engineering (XTEE-101)
TOTAL
Apr-2016
THIRD Semester EDP No. 100000003
TOTAL
MM FOURTH Semester EDP No. 100000004 Apr-2016
Circuit Theory (XTEE-301)
Laboratory-VI (Electronic Circuits) (XTEC-409)
Asynchronous Machines (XTEE-401)
TOTAL
April-2018TPTTTT OM MM TOTALGeneral Fitness (GF5)Electric Power Utilization (XTEE-601)Subject NameSIXTH Semester EDP No. 100000006 Nov-2017TP OMTTT MM
FIFTH Semester EDP No. 100000005
Synchronous Machines (XTEE-501)
Industrial Training(Undertaken after 4th semester) (XTEE-
Laboratory-XII (Micro controller & PLC ) (XTEE-608)
TOTAL
Nov-2018
SEVENTH Semester EDP No. 100000007
MM TOTALEIGHTH Semester EDP No. 100000008 April-2018
Power System Analysis (XTEE-801)
Project Work (XTEE-807)
TOTAL
Total Marks Obtained:
`.trim();

/** Running trimester count 1–12 (no Year headings). */
export const TRIMESTER_1_TO_12 = `
PACIFIC INSTITUTE OF TECHNOLOGY
Bachelor of Engineering (Software)
Name: T. Student
${Array.from({ length: 12 }, (_, i) => `Trimester ${i + 1}\nSE${101 + i} Subject ${i + 1} A`).join("\n")}
`.trim();

/** Nepal: Year I Part I / Part II … Year IV (Part = semester within a year). */
export const NEPAL_YEAR_PART = `
TRIBHUVAN UNIVERSITY
INSTITUTE OF ENGINEERING
Name: N. Student
Bachelor of Engineering (Civil)

Year I Part I
CE101 Engineering Mathematics A
CE102 Engineering Drawing B
Year I Part II
CE103 Physics A
CE104 Chemistry B

Year II Part I
CE201 Strength of Materials A
CE202 Surveying B
Year II Part II
CE203 Fluid Mechanics A
CE204 Building Materials B

Year III Part I
CE301 Structural Analysis A
CE302 Geotech B
Year III Part II
CE303 RCC Design A
CE304 Transportation B

Year IV Part I
CE401 Project Phase I A
CE402 Estimation B
Year IV Part II
CE403 Project Phase II A
CE404 Professional Practice A
`.trim();

/** UK Year 1–3 blocks plus an explicit programme length. */
export const UK_YEAR_BLOCKS_PROGRAMME_LENGTH = `
UNIVERSITY OF MIDLANDS
BEng (Hons) Mechanical Engineering
Name: J. Taylor
Programme length: 3 years
Mode of study: Full-time

Year 1
ME1101 Engineering Mathematics A
ME1102 Engineering Mechanics A
ME1103 Materials B

Year 2
ME2201 Solid Mechanics A
ME2202 Dynamics A
ME2203 Thermodynamics B

Year 3
ME3301 Machine Design A
ME3302 Individual Project A
ME3303 Industrial Management B
`.trim();

/**
 * UK transcript as read live (made-up data): "Programme length: 3 years",
 * Year 1–3 headings repeated on page headers, "Year N Semester M" and
 * "Year N results" headings, FHEQ "Level 4–6" labels and a year summary table.
 * Must read 3 years with no conflict (Level 6 is not year 6).
 */
export const UK_YEAR_HEADINGS_REPEATED_WITH_LEVELS = `
--- page 1 ---
UNIVERSITY OF TESTSHIRE
Academic Transcript
Name: Test Applicant (synthetic)
Programme: BEng (Hons) Mechanical Engineering
Programme length: 3 years
Mode of attendance: Full-time
Year 1 (Level 4)
Year 1 Semester 1
ME4101 Engineering Mathematics 20 68
ME4102 Engineering Mechanics 20 64
Year 1 Semester 2
ME4103 Materials 20 61
--- page 2 ---
UNIVERSITY OF TESTSHIRE  Year 1
Year 1 results: 120 credits, average 64%
Year 2 (Level 5)
Year 2 Semester 1
ME5201 Solid Mechanics 20 62
Year 2 Semester 2
ME5202 Thermodynamics 20 66
Year 2 results: 120 credits, average 64%
--- page 3 ---
Year 3 (Level 6)
Year 3 Semester 1
ME6301 Machine Design 20 70
Year 3 Semester 2
ME6302 Individual Project 40 72
Level 6 Credits 120
Summary of results
Year 1  Level 4  120 credits  64%
Year 2  Level 5  120 credits  64%
Year 3  Level 6  120 credits  71%
`.trim();

/** Scanned BEng with OCR semester variants (Semester l, SEMESTER-1, Sem. 1, 1st Semester). */
export const BENG_OCR_SEMESTER_VARIANTS = `
STATE ENGINEERING COLLEGE
BEng Electrical and Electronic Engineering
Name: O. C. Reader

Semester l
EE101 Mathematics A
EE102 Circuits B
SEMESTER-2
EE201 Electronics A
EE202 Digital Logic B
Sem. 3
EE301 Signals A
EE302 Power B
4th Semester
EE401 Control A
EE402 Machines B
Semester 5
EE501 Communications A
EE502 Embedded B
Semester 6
EE601 Power Systems A
EE602 Project I B
7th Semester
EE701 High Voltage A
EE702 Project II B
Semester 8
EE801 Industrial Training A
EE802 Seminar A
`.trim();

/** Physics transcript: only Semester 3–6 printed; numbering implies 6 semesters → 3 yr. */
export const PHYSICS_SEM_3_TO_6 = `
FACULTY OF SCIENCE
Bachelor of Science (Physics)
Name: P. Student
Programme structure: 6 semesters

Semester 3
PH301 Classical Mechanics A
PH302 Mathematical Physics B
Semester 4
PH401 Electromagnetism A
PH402 Quantum Mechanics I B
Semester 5
PH501 Statistical Physics A
PH502 Quantum Mechanics II B
Semester 6
PH601 Solid State Physics A
PH602 Project A
`.trim();

/** Header says 3 years; Semester I–VIII imply 4 — must conflict, not pick 4. */
export const HEADER_3_VS_SEMESTER_VIII = `
INSTITUTE OF TECHNOLOGY
Bachelor of Technology
Name: C. Conflict
Duration 3 Years
Branch: Computer Engineering

Semester I
CS101 Programming A
CS102 Mathematics B
Semester II
CS201 Data Structures A
CS202 Discrete Maths B
Semester III
CS301 Algorithms A
CS302 DBMS B
Semester IV
CS401 OS A
CS402 Networks B
Semester V
CS501 Software Engineering A
CS502 Compiler B
Semester VI
CS601 AI A
CS602 Web B
Semester VII
CS701 Project I A
CS702 Elective B
Semester VIII
CS801 Project II A
CS802 Seminar A
`.trim();
