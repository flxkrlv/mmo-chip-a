* 14 - Incomplete circuit with floating nodes
* iso1/iso2/isog are only connected through a capacitor at DC; n2 is open.
V1 vdd 0 5
R1 vdd mid 10k
R2 mid n2 10k
R3 iso1 iso2 10k
R4 iso2 isog 10k
C1 isog 0 1u
.op
.end
