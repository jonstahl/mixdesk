package Plugins::Mixdesk::Spouse;

# Database side of spouse mode: which of the chosen artists the library has,
# and changes to the list. Artists are kept by name, since contributor ids
# change when the library is rescanned from scratch. Everything takes a DBI
# handle or plain lists so it can be tested without a server.
#
# Names are held as characters, as Slim::Schema gives them to the patched
# getMix that compares against them. The raw database handle deals in UTF-8
# bytes, so they're encoded on the way in.

use strict;

# A name as characters. Versions up to 1.7.0 saved the database's bytes, which
# this also puts right. A real name never reads as UTF-8 bytes by accident:
# that would take a run like "Ã¶".
sub text {
	my $s = shift;
	return '' unless defined $s;
	my $bytes = $s;
	return $bytes if utf8::downgrade($bytes, 1) && utf8::decode($bytes);
	utf8::upgrade($s);
	return $s;
}

# A name as the raw database handle has it.
sub bytes {
	my $s = text(shift);
	utf8::encode($s);
	return $s;
}

# Current {id, name} for each name. Names not in the library are left out here
# but stay on the saved list, since they may only be missing during a rescan.
sub artists {
	my ($dbh, $names) = @_;
	my @found;
	for my $name (@$names) {
		my ($id) = $dbh->selectrow_array('SELECT id FROM contributors WHERE name = ? ORDER BY id LIMIT 1', undef, bytes($name));
		push @found, { id => $id, name => text($name) } if defined $id;
	}
	return \@found;
}

# The list with one name added and/or one removed.
sub edit {
	my ($names, %o) = @_;
	my @names = map { text($_) } @$names;
	if (defined $o{remove}) {
		my $gone = text($o{remove});
		@names = grep { $_ ne $gone } @names;
	}
	if (defined $o{add}) {
		my $new = text($o{add});
		push @names, $new if length $new && !grep { $_ eq $new } @names;
	}
	return \@names;
}

1;
