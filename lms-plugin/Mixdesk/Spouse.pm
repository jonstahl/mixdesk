package Plugins::Mixdesk::Spouse;

# Database side of spouse mode: the artists' names behind ids, and back.
# Artists are kept by name, since contributor ids change when the library is
# rescanned from scratch. Everything takes a DBI handle so it can be tested
# without a server.

use strict;

sub _marks {
	return join ',', ('?') x scalar @_;
}

# Names for contributor ids, in the order given; ids that no longer exist are dropped.
sub names {
	my ($dbh, $ids) = @_;
	return [] unless @$ids;
	my %name = map { $_->[0] => $_->[1] } @{
		$dbh->selectall_arrayref('SELECT id, name FROM contributors WHERE id IN (' . _marks(@$ids) . ')', undef, @$ids)
	};
	return [ map { $name{$_} } grep { defined $name{$_} } @$ids ];
}

# Current {id, name} for each name; names no longer in the library are dropped.
sub artists {
	my ($dbh, $names) = @_;
	my @found;
	for my $name (@$names) {
		my ($id) = $dbh->selectrow_array('SELECT id FROM contributors WHERE name = ? ORDER BY id LIMIT 1', undef, $name);
		push @found, { id => $id, name => $name } if defined $id;
	}
	return \@found;
}

1;
