* 18 - Long vertical stack under row-budget pressure
* Eight series resistors and four series diodes form a 12-device stack.
.model dmod d is=1e-14 n=1
V1 vdd 0 5
R1 vdd n1 1k
R2 n1 n2 1k
R3 n2 n3 1k
R4 n3 n4 1k
R5 n4 n5 1k
R6 n5 n6 1k
R7 n6 n7 1k
R8 n7 n8 1k
D1 n8 n9 dmod
D2 n9 n10 dmod
D3 n10 n11 dmod
D4 n11 0 dmod
.op
.end
