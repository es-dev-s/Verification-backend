/**
 * SYN03 / TEST_SriLanka_Level_Semester layout (synthetic QA text from the
 * uploaded PDF). Degree uses Sri Lankan wording "Bachelor of the Science of
 * Engineering" on a Degree: line — heuristics must keep a non-empty title.
 */
export const SRI_LANKA_LEVEL_SEMESTER_EDUCATION = {
  id: "sri-lanka-level-semester-education",
  sourceName: "SYN03_LK_ElectronicTelecom_Level_Semester.pdf",
  expectedTitle:
    "Bachelor of the Science of Engineering (Honours) in Electronic and Telecommunication Engineering",
  expectedField: "Electronic and Telecommunication Engineering",
  expectedAwardLevel: "honours" as const,
  expectedAqf: 8,
  text: `
--- page 1 ---
University of Sampleaya (Test), Sri Lanka
ACADEMIC TRANSCRIPT
Name: Test Applicant Three (synthetic)
Degree: Bachelor of the Science of Engineering (Honours) in Electronic and Telecommunication Engineering
Field of Study: Electronic and Telecommunication Engineering
Index No: 160003T Date of Admission: 15 March 2017
Level 1 Semester 1 (Academic Year 2017/2018)
Course Code Course Title
Credits
Grade
Grade Point
MA1001
Engineering Mathematics I
B
PH1002
Engineering Physics
B+
CH1003
Engineering Chemistry
C-
MA1004
Engineering Drawing and CAD
B
CS1005
Programming in C
C+
MA1006
Communication Skills
C
Level 1 Semester 2 (Academic Year 2017/2018)
MA1011
Engineering Mathematics II
C+
PH1012
Physics Laboratory
C-
MA1013
Workshop Practice
C+
MA1014
Environmental Studies
C+
MA1015
Linear Algebra and Differential Equations
C
CH1016
Chemistry Laboratory
C-
Level 2 Semester 1 (Academic Year 2018/2019)
MA2001
Probability and Statistics
B
MA2002
Engineering Mathematics III
C
MA2003
Numerical Methods
B-
EN2004
Circuit Theory
B
EN2005
Electromagnetic Theory
C+
EN2006
Signals and Systems
B-
Level 2 Semester 2 (Academic Year 2018/2019)
EN2011
Electronic Measurements
C
EN2012
Control Systems
B
EN2013
Analog Electronics
C+
EN2014
Analog Communication Systems
C
EN2015
Digital Electronics
C+
EN2016
Digital Communication Systems
B-
SYNTHETIC DOCUMENT - generated for software QA testing only. Not a real academic record.
Page 1

--- page 2 ---
Level 3 Semester 1 (Academic Year 2019/2020)
EN3001
Semiconductor Devices
B+
EN3002
Antennas and Wave Propagation
C+
EN3003
Electrical Machines I
B+
EN3004
Microprocessors and Interfacing
C+
EN3005
Microwave Engineering
C-
EN3006
Microcontrollers and Embedded Systems
C+
Level 3 Semester 2 (Academic Year 2019/2020)
EN3011
Optical Fibre Communication
A
EN3012
VLSI Design
C-
EN3013
Mobile and Wireless Communication
B
EN3014
Digital Signal Processing
C
EN3015
Satellite Communication
C+
EN3016
Analog Integrated Circuits
C+
Level 4 Semester 1 (Academic Year 2020/2021)
EN4001
Information Theory and Coding
A-
EN4002
Electrical Machines II
B+
EN4003
Electronic Instrumentation
C
EN4004
Telecommunication Networks
C+
EN4005
Digital System Design with FPGA
C+
EN4006
Computer Networks
C+
Level 4 Semester 2 (Academic Year 2020/2021)
EN4011
Optoelectronics
B-
EN4012
RF Circuit Design
B-
EN4013
Industrial Training
B
EN4014
Group Design Project
B-
EN4015
Research Project
C
EN4016
Engineering Economics
C+
Cumulative GPA: 1.53 / 4.00 Total credits earned: 143
Date of Award: 20 January 2021 Class: Second Class (Upper Division)
SYNTHETIC DOCUMENT - generated for software QA testing only. Not a real academic record.
Page 2
`.trim(),
};
