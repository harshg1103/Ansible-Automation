       IDENTIFICATION DIVISION.
       PROGRAM-ID. PAYROLL.
       AUTHOR. ZOWE-ANSIBLE-DEMO.
      *================================================================*
      * DEMO COBOL PAYROLL BATCH PROGRAM DEPLOYED VIA ANSIBLE + ZOWE   *
      *================================================================*
       ENVIRONMENT DIVISION.
       DATA DIVISION.
       WORKING-STORAGE SECTION.
       01  WS-HDR              PIC X(48) VALUE
           "ZOWE + ANSIBLE BATCH PAYROLL REPORT (SYS1/JES2)".
       01  WS-TOTAL-PAY        PIC 9(6)V99 VALUE 0.
       01  WS-EMP-COUNT        PIC 9(2) VALUE 4.
       PROCEDURE DIVISION.
       MAIN-PARA.
           DISPLAY WS-HDR.
           DISPLAY "EMP-101  A. SHARMA     HOURS: 40  NET: $2400.00".
           DISPLAY "EMP-102  R. PATEL      HOURS: 42  NET: $2640.00".
           DISPLAY "EMP-103  M. KHAN       HOURS: 38  NET: $2280.00".
           DISPLAY "EMP-104  S. VERMA      HOURS: 40  NET: $2500.00".
           DISPLAY "------------------------------------------------".
           DISPLAY "TOTAL EMPLOYEES PROCESSED : 04".
           DISPLAY "TOTAL NET PAYROLL DISBURSED: $9820.00".
           DISPLAY "STATUS: BATCH COMPLETED SUCCESSFULLY".
           STOP RUN.
