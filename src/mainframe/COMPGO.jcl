//PAYROLLJ JOB (ACCT001),'ANSIBLE ZOWE DEMO',
//             CLASS=A,MSGCLASS=X,MSGLEVEL=(1,1),
//             NOTIFY=&SYSUID
//*===================================================================*
//* COMPILE, LINK-EDIT, AND EXECUTE PAYROLL COBOL PROGRAM             *
//*===================================================================*
//STEP1    EXEC IGYWCLG,PARM.COBOL='LIST,MAP,XREF'
//COBOL.SYSIN  DD DSN=ZOSMF.DEMO.COBOL(PAYROLL),DISP=SHR
//LKED.SYSLMOD DD DSN=ZOSMF.DEMO.LOAD(PAYROLL),DISP=SHR
//GO.SYSOUT    DD SYSOUT=*
//GO.SYSPRINT  DD SYSOUT=*
