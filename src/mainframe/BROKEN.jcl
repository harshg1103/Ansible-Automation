//BADJOB01 JOB (ACCT001),'JCL ERROR DEMO',
//             CLASS=A,MSGCLASS=X,MSGLEVEL=(1,1)
//*===================================================================*
//* INTENTIONAL ERROR: REFERENCES A NON-EXISTENT DATASET              *
//*===================================================================*
//STEP1    EXEC PGM=IEFBR14
//MISSING  DD DSN=ZOSMF.DEMO.NONEXIST.DATA,DISP=SHR
